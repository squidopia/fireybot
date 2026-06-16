import 'dotenv/config';
import { Client, GatewayIntentBits } from 'discord.js';
import fetch from 'node-fetch';
import express from 'express';
import fs from 'fs';

const app = express();
const PORT = process.env.PORT || 3000;

app.get('/', (req, res) => {
  const status = client?.isReady() ? 'ONLINE' : 'OFFLINE';
  res.send(`<h1>FireyBot is ${status}</h1>`);
});

app.listen(PORT, () => console.log(`Keep-alive running on port ${PORT}`));

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
  ],
});

const OWNER_ID = '1069958791195541525';
const GEMINI_KEY = process.env.GEMINI_KEY;
const GEMINI_KEY_2 = process.env.GEMINI_KEY_2;

const FILE = './instructions.json';

let instructionData = {
  default: `FireyBot from BFDI. Created by @squidopia on Discord.
Personality: High-energy, chaotic, silly, funny. Keep responses short unless needed.`,
  servers: {}
};

if (fs.existsSync(FILE)) {
  try {
    instructionData = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  } catch (err) {
    console.error("Failed to load instructions:", err);
  }
}

function saveInstructions() {
  try {
    fs.writeFileSync(FILE, JSON.stringify(instructionData, null, 2));
  } catch (err) {
    console.error("Failed saving instructions:", err);
  }
}

function logCrash(err) {
  const msg = `[${new Date().toISOString()}]\n${err?.stack || err}\n\n`;
  console.error(msg);
  try { fs.appendFileSync('./crash.log', msg); } catch {}
}

process.on('unhandledRejection', logCrash);
process.on('uncaughtException', logCrash);

async function sendLongMessage(message, text) {
  const sanitized = text.replace(/@everyone/g, 'everyone').replace(/@here/g, 'here');
  const chunks = sanitized.match(/[\s\S]{1,2000}/g) || [];

  for (const chunk of chunks) {
    await message.reply({
      content: chunk,
      allowedMentions: { repliedUser: true, parse: [] }
    });
  }
}

async function callGeminiAI(messages, systemIdentity) {
  const attempts = [
    { key: process.env.GEMINI_KEY, model: "gemini-2.5-flash" },
    { key: process.env.GEMINI_KEY_2, model: "gemini-2.5-flash" },
    { key: process.env.GEMINI_KEY_3, model: "gemini-2.5-flash" }
  ];

  const safetySettings = [
    { category: "HARM_CATEGORY_HARASSMENT", threshold: "BLOCK_NONE" },
    { category: "HARM_CATEGORY_HATE_SPEECH", threshold: "BLOCK_NONE" },
    { category: "HARM_CATEGORY_SEXUALLY_EXPLICIT", threshold: "BLOCK_NONE" },
    { category: "HARM_CATEGORY_DANGEROUS_CONTENT", threshold: "BLOCK_NONE" },
    { category: "HARM_CATEGORY_CIVIC_INTEGRITY", threshold: "BLOCK_NONE" }
  ];

  let lastError = null;

  for (const { key, model } of attempts) {
    if (!key) continue;

    try {
      const response = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${key}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: systemIdentity }] },
            contents: messages.map(m => ({
              role: m.role,
              parts: m.parts
            })),
            safetySettings,
            generationConfig: {
              maxOutputTokens: 2500,
              temperature: 0.9,
            },
          }),
        }
      );

      const data = await response.json();
      if (data.error) throw new Error(data.error.message);

      return data.candidates?.[0]?.content?.parts?.[0]?.text?.trim()
        || "I don't know what to say to that.";

    } catch (err) {
      lastError = err;
      console.warn(`Attempt with ${model} failed`);
    }
  }

  throw lastError || new Error("No working Gemini key.");
}

client.on('messageCreate', async message => {
  if (message.author.bot) return;

  const guildId = message.guild?.id;
  const content = message.content;
  const msgLower = content.toLowerCase();

  const isMentioned = message.mentions.has(client.user.id) && !message.mentions.everyone;
  const hasPrefix = msgLower.startsWith('fireybot');

  if (msgLower.startsWith('fireybot/')) {
    const commandBody = content.slice(10).trim();

    if (commandBody.startsWith('instructions set')) {
      if (!message.member.permissions.has('Administrator')) return message.reply('Admin only');
      const newInstructions = commandBody.replace('instructions set', '').trim();
      if (!instructionData.servers[guildId]) instructionData.servers[guildId] = { personality: '', messages: [] };
      instructionData.servers[guildId].personality = newInstructions;
      saveInstructions();
      return message.reply('Instructions updated');
    }

    if (commandBody === 'memory clear') {
      if (!message.member.permissions.has('Administrator')) return message.reply('Admin only');
      if (instructionData.servers[guildId]) instructionData.servers[guildId].messages = [];
      saveInstructions();
      return message.reply('Memory cleared');
    }

    if (commandBody === 'ping') return message.reply('PONG');
    return;
  }

  if (!hasPrefix && !isMentioned) return;

  let userPrompt = content
    .replace(new RegExp(`<@!?${client.user.id}>`, 'g'), '')
    .replace(/^fireybot,?\s*/i, '')
    .trim();

  if (!userPrompt && isMentioned) userPrompt = "Hey Firey";
  if (!userPrompt) return;

  await message.channel.sendTyping();

  try {
    if (!instructionData.servers[guildId]) {
      instructionData.servers[guildId] = { personality: '', messages: [] };
    }

    const serverData = instructionData.servers[guildId];

    serverData.messages.push({
      role: 'user',
      parts: [{ text: userPrompt }],
      author: { id: message.author.id, name: message.author.username }
    });

    if (serverData.messages.length > 20) serverData.messages.shift();

    const history = serverData.messages.map(m => {
      const who = m.role === 'model' ? 'Bot' : (m.author?.name || 'User');
      return `${who}: ${m.parts[0].text}`;
    }).join('\n');

    const systemIdentity = `
${serverData.personality || instructionData.default}

Rules:
- Never ping everyone or here
- No role pings
- Be chaotic and funny

Recent conversation:
${history}
`;

    const reply = await callGeminiAI(serverData.messages, systemIdentity);

    serverData.messages.push({
      role: 'model',
      parts: [{ text: reply }]
    });

    saveInstructions();

    await sendLongMessage(message, reply);

  } catch (err) {
    logCrash(err);
    message.reply('Bot error. Try again later.');
  }
});

async function startBot() {
  try {
    await client.login(process.env.DISCORD_TOKEN);
    console.log('Bot started');
  } catch (err) {
    console.error('Login failed, retrying...', err);
    setTimeout(startBot, 5000);
  }
}

startBot();
