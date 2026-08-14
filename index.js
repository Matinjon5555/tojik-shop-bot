require('dotenv').config();
const { Telegraf, Markup, session } = require('telegraf');
const express = require('express');
const fs = require('fs');
const path = require('path');

const BOT_TOKEN = process.env.BOT_TOKEN;
const ADMIN_CHAT_ID = process.env.ADMIN_CHAT_ID; // your Telegram numeric chat ID
const SHOP_NAME = process.env.SHOP_NAME || 'Tojik Online Shop';

if (!BOT_TOKEN) {
  console.error('❌ BOT_TOKEN дар .env ёфт нашуд. Файли .env-ро тибқи .env.example пур кунед.');
  process.exit(1);
}

const bot = new Telegraf(BOT_TOKEN);
bot.use(session());

// ---------- Load products ----------
function loadProducts() {
  const raw = fs.readFileSync(path.join(__dirname, 'products.json'), 'utf-8');
  return JSON.parse(raw);
}

// ---------- Session helpers ----------
function ensureSession(ctx) {
  if (!ctx.session) ctx.session = {};
  if (!ctx.session.cart) ctx.session.cart = {}; // { productId: qty }
  if (!ctx.session.checkout) ctx.session.checkout = null; // { step, name, phone, address }
  return ctx.session;
}

function cartTotal(session, products) {
  let total = 0;
  let count = 0;
  for (const [id, qty] of Object.entries(session.cart)) {
    const p = products.find((x) => x.id === id);
    if (p) {
      total += p.price * qty;
      count += qty;
    }
  }
  return { total, count };
}

// ---------- Keyboards ----------
function mainMenuKeyboard() {
  return Markup.keyboard([
    ['🛍️ Каталог', '🛒 Сабади ман'],
    ['ℹ️ Дар бораи мо', '📞 Тамос бо мо'],
  ]).resize();
}

function categoriesKeyboard(products) {
  const categories = [...new Set(products.map((p) => p.category))];
  const buttons = categories.map((c) => [Markup.button.callback(c, `cat_${c}`)]);
  buttons.push([Markup.button.callback('📋 Ҳамаи маҳсулот', 'cat_all')]);
  return Markup.inlineKeyboard(buttons);
}

function productKeyboard(product) {
  return Markup.inlineKeyboard([
    [Markup.button.callback('➕ Илова ба сабад', `add_${product.id}`)],
    [Markup.button.callback('⬅️ Бозгашт ба категорияҳо', 'back_categories')],
  ]);
}

function cartKeyboard(session, products) {
  const rows = [];
  for (const [id, qty] of Object.entries(session.cart)) {
    const p = products.find((x) => x.id === id);
    if (!p) continue;
    rows.push([
      Markup.button.callback(`➖`, `dec_${id}`),
      Markup.button.callback(`${p.name} x${qty}`, `noop`),
      Markup.button.callback(`➕`, `inc_${id}`),
    ]);
  }
  if (rows.length > 0) {
    rows.push([Markup.button.callback('✅ Фармоиш додан', 'checkout_start')]);
    rows.push([Markup.button.callback('🗑️ Тоза кардани сабад', 'clear_cart')]);
  }
  return Markup.inlineKeyboard(rows);
}

// ---------- /start ----------
bot.start((ctx) => {
  ensureSession(ctx);
  ctx.reply(
    `🇹🇯 Хуш омадед ба *${SHOP_NAME}*!\n\nДар ин ҷо шумо метавонед маҳсулотро бинед, ба сабад илова кунед ва фармоиш диҳед. 🛍️\n\nАз тугмаҳои поён истифода баред 👇`,
    { parse_mode: 'Markdown', ...mainMenuKeyboard() }
  );
});

// ---------- Каталог ----------
bot.hears('🛍️ Каталог', (ctx) => {
  const products = loadProducts();
  ctx.reply('Категорияро интихоб кунед 👇', categoriesKeyboard(products));
});

bot.action(/cat_(.+)/, async (ctx) => {
  await ctx.answerCbQuery();
  const products = loadProducts();
  const cat = ctx.match[1];
  const list = cat === 'all' ? products : products.filter((p) => p.category === cat);

  if (list.length === 0) {
    return ctx.reply('Дар ин категория ҳоло маҳсулот нест.');
  }

  for (const p of list) {
    const statusText = p.in_stock ? '✅ Мавҷуд аст' : '❌ Тамом шудааст';
    const caption =
      `*${p.name}*\n` +
      `💰 Нарх: ${p.price} сомонӣ\n` +
      `📦 ${statusText}\n\n` +
      `${p.description}`;
    try {
      await ctx.replyWithPhoto(p.image, {
        caption,
        parse_mode: 'Markdown',
        ...(p.in_stock ? productKeyboard(p) : {}),
      });
    } catch (e) {
      await ctx.reply(caption, { parse_mode: 'Markdown', ...(p.in_stock ? productKeyboard(p) : {}) });
    }
  }
});

bot.action('back_categories', async (ctx) => {
  await ctx.answerCbQuery();
  const products = loadProducts();
  ctx.reply('Категорияро интихоб кунед 👇', categoriesKeyboard(products));
});

// ---------- Сабад: илова/тағйир ----------
bot.action(/add_(.+)/, async (ctx) => {
  const session = ensureSession(ctx);
  const id = ctx.match[1];
  session.cart[id] = (session.cart[id] || 0) + 1;
  await ctx.answerCbQuery('✅ Ба сабад илова шуд!');
});

bot.action(/inc_(.+)/, async (ctx) => {
  const session = ensureSession(ctx);
  const id = ctx.match[1];
  session.cart[id] = (session.cart[id] || 0) + 1;
  await ctx.answerCbQuery();
  await refreshCartMessage(ctx);
});

bot.action(/dec_(.+)/, async (ctx) => {
  const session = ensureSession(ctx);
  const id = ctx.match[1];
  if (session.cart[id]) {
    session.cart[id] -= 1;
    if (session.cart[id] <= 0) delete session.cart[id];
  }
  await ctx.answerCbQuery();
  await refreshCartMessage(ctx);
});

bot.action('clear_cart', async (ctx) => {
  const session = ensureSession(ctx);
  session.cart = {};
  await ctx.answerCbQuery('🗑️ Сабад тоза шуд');
  await refreshCartMessage(ctx);
});

bot.action('noop', async (ctx) => ctx.answerCbQuery());

async function refreshCartMessage(ctx) {
  const session = ensureSession(ctx);
  const products = loadProducts();
  const { total, count } = cartTotal(session, products);
  if (count === 0) {
    return ctx.editMessageText('🛒 Сабади шумо холист.').catch(() => {});
  }
  let text = '🛒 *Сабади шумо:*\n\n';
  for (const [id, qty] of Object.entries(session.cart)) {
    const p = products.find((x) => x.id === id);
    if (p) text += `• ${p.name} — ${qty} дона x ${p.price} сомонӣ = ${p.price * qty} сомонӣ\n`;
  }
  text += `\n💰 *Ҳамагӣ: ${total} сомонӣ*`;
  await ctx.editMessageText(text, { parse_mode: 'Markdown', ...cartKeyboard(session, products) }).catch(() => {});
}

bot.hears('🛒 Сабади ман', (ctx) => {
  const session = ensureSession(ctx);
  const products = loadProducts();
  const { total, count } = cartTotal(session, products);
  if (count === 0) {
    return ctx.reply('🛒 Сабади шумо холист. Аз "Каталог" маҳсулот илова кунед.');
  }
  let text = '🛒 *Сабади шумо:*\n\n';
  for (const [id, qty] of Object.entries(session.cart)) {
    const p = products.find((x) => x.id === id);
    if (p) text += `• ${p.name} — ${qty} дона x ${p.price} сомонӣ = ${p.price * qty} сомонӣ\n`;
  }
  text += `\n💰 *Ҳамагӣ: ${total} сомонӣ*`;
  ctx.reply(text, { parse_mode: 'Markdown', ...cartKeyboard(session, products) });
});

// ---------- Checkout (фармоиш) ----------
bot.action('checkout_start', async (ctx) => {
  const session = ensureSession(ctx);
  const products = loadProducts();
  const { count } = cartTotal(session, products);
  if (count === 0) {
    return ctx.answerCbQuery('Сабади шумо холист!');
  }
  await ctx.answerCbQuery();
  session.checkout = { step: 'name' };
  await ctx.reply('✍️ Лутфан, номи пурраи худро нависед:');
});

bot.on('text', async (ctx, next) => {
  const session = ensureSession(ctx);
  if (!session.checkout) return next();

  const step = session.checkout.step;

  if (step === 'name') {
    session.checkout.name = ctx.message.text;
    session.checkout.step = 'phone';
    return ctx.reply('📞 Лутфан, рақами телефони худро нависед (масалан: 900123456):');
  }

  if (step === 'phone') {
    session.checkout.phone = ctx.message.text;
    session.checkout.step = 'address';
    return ctx.reply('🏠 Лутфан, суроғаи расониданро нависед:');
  }

  if (step === 'address') {
    session.checkout.address = ctx.message.text;
    const products = loadProducts();
    const { total } = cartTotal(session, products);

    let orderText = `🆕 *Фармоиши нав!*\n\n`;
    orderText += `👤 Ном: ${session.checkout.name}\n`;
    orderText += `📞 Телефон: ${session.checkout.phone}\n`;
    orderText += `🏠 Суроға: ${session.checkout.address}\n\n`;
    orderText += `🛒 *Маҳсулот:*\n`;
    for (const [id, qty] of Object.entries(session.cart)) {
      const p = products.find((x) => x.id === id);
      if (p) orderText += `• ${p.name} — ${qty} дона x ${p.price} сомонӣ\n`;
    }
    orderText += `\n💰 *Ҳамагӣ: ${total} сомонӣ*`;
    orderText += `\n\n👤 Мизоҷ: [${ctx.from.first_name || ''}](tg://user?id=${ctx.from.id}) (id: ${ctx.from.id})`;

    // Ба админ фиристодан
    if (ADMIN_CHAT_ID) {
      try {
        await ctx.telegram.sendMessage(ADMIN_CHAT_ID, orderText, { parse_mode: 'Markdown' });
      } catch (e) {
        console.error('Хатогӣ ҳангоми фиристодан ба админ:', e.message);
      }
    } else {
      console.warn('⚠️ ADMIN_CHAT_ID танзим нашудааст — фармоиш фиристода нашуд.');
    }

    await ctx.reply(
      '✅ Фармоиши шумо қабул шуд! Мо ба зудӣ бо шумо тамос мегирем. Ташаккур барои интихоби мо! 🙏',
      mainMenuKeyboard()
    );

    session.cart = {};
    session.checkout = null;
    return;
  }
});

// ---------- Дигар менюҳо ----------
bot.hears('ℹ️ Дар бораи мо', (ctx) => {
  ctx.reply(
    `🇹🇯 *${SHOP_NAME}* — мағозаи онлайнии тоҷикӣ барои хариди осон, зуд ва бехатар.\n\n🛍️ Маҳсулоти босифат, нархҳои дастрас ва хизматрасонии боэътимод.`,
    { parse_mode: 'Markdown' }
  );
});

bot.hears('📞 Тамос бо мо', (ctx) => {
  ctx.reply('📞 Барои саволҳо метавонед ба ин бот ё рақами мо муроҷиат кунед.\n\nМо ҳамеша омодаем кӯмак кунем! 🙌');
});

bot.catch((err, ctx) => {
  console.error('Хатогии бот:', err);
  ctx.reply('⚠️ Хатогӣ рӯй дод. Лутфан, бори дигар кӯшиш кунед.').catch(() => {});
});

// ---------- Express health-check server (барои Render) ----------
const app = express();
app.get('/', (req, res) => res.send(`${SHOP_NAME} bot is running ✅`));
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`🌐 Health-check server дар порти ${PORT} кор мекунад`));

// ---------- Оғози бот ----------
bot.launch().then(() => console.log('🤖 Бот оғоз шуд (polling)'));

process.once('SIGINT', () => bot.stop('SIGINT'));
process.once('SIGTERM', () => bot.stop('SIGTERM'));
