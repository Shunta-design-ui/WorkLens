require('dotenv').config();
const puppeteer = require('puppeteer');
const axios = require('axios');
const fs = require('fs');

// =========================================
// 絞り込みキーワード（自由に追加・変更OK）
// =========================================
const KEYWORDS = ['WordPress', 'STUDIO', 'ワードプレス'];

// 通知済み案件を記録するファイル
const NOTIFIED_FILE = './notified.json';

// -------------------------------------------
// 重複チェック用ファイルの読み書き
// -------------------------------------------
function loadNotified() {
  try {
    const data = JSON.parse(fs.readFileSync(NOTIFIED_FILE, 'utf8'));
    return new Set(data);
  } catch {
    return new Set(); // ファイルがなければ空で始める
  }
}

function saveNotified(notifiedSet) {
  fs.writeFileSync(NOTIFIED_FILE, JSON.stringify([...notifiedSet], null, 2));
}

// -------------------------------------------
// キーワードマッチ
// -------------------------------------------
function matchesKeyword(title) {
  return KEYWORDS.find((kw) => title.toLowerCase().includes(kw.toLowerCase()));
}

// -------------------------------------------
// LINE に通知を送る
// -------------------------------------------
async function sendLineNotification(jobs) {
  const token = process.env.LINE_CHANNEL_ACCESS_TOKEN;
  const userId = process.env.LINE_USER_ID;

  if (!token || !userId) {
    console.error('.env に LINE_CHANNEL_ACCESS_TOKEN と LINE_USER_ID を設定してください。');
    return;
  }

  const header = `【新着案件 ${jobs.length} 件】\nキーワード: ${KEYWORDS.join(' / ')}\n`;
  const body = jobs
    .map((job, i) => `\n[${i + 1}] ${job.title}\nサイト: ${job.source}\n${job.link}`)
    .join('\n');

  try {
    await axios.post(
      'https://api.line.me/v2/bot/message/push',
      {
        to: userId,
        messages: [{ type: 'text', text: header + body }],
      },
      {
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
      }
    );
    console.log(`LINE に通知を送りました（${jobs.length} 件）`);
  } catch (error) {
    const detail = error.response ? JSON.stringify(error.response.data) : error.message;
    console.error('LINE 通知の送信に失敗しました:', detail);
  }
}

// -------------------------------------------
// クラウドワークス から案件を取得
// -------------------------------------------
async function fetchCrowdworks(page) {
  await page.goto('https://crowdworks.jp/public/jobs?order=new', {
    waitUntil: 'networkidle2',
    timeout: 30000,
  });

  return page.evaluate(() => {
    const results = [];
    document.querySelectorAll('a[href*="/public/jobs/"]').forEach((el) => {
      const title = el.textContent.trim();
      const href = el.getAttribute('href');
      if (
        title.length > 5 &&
        href.match(/\/public\/jobs\/\d+/) &&
        !results.find((j) => j.link === href)
      ) {
        results.push({ title, link: 'https://crowdworks.jp' + href, source: 'クラウドワークス' });
      }
    });
    return results;
  });
}

// -------------------------------------------
// ランサーズ から案件を取得
// -------------------------------------------
async function fetchLancers(page) {
  await page.goto('https://www.lancers.jp/work/search?open=1&sort=new', {
    waitUntil: 'networkidle2',
    timeout: 30000,
  });

  return page.evaluate(() => {
    const results = [];
    document.querySelectorAll('a.p-search-job-media__title').forEach((el) => {
      const href = el.getAttribute('href');
      const clone = el.cloneNode(true);
      clone.querySelectorAll('ul').forEach((ul) => ul.remove());
      const title = clone.textContent.trim();
      if (title.length > 5 && !results.find((j) => j.link === href)) {
        results.push({ title, link: 'https://www.lancers.jp' + href, source: 'ランサーズ' });
      }
    });
    return results;
  });
}

// -------------------------------------------
// メイン処理（scheduler.js からも呼び出せる）
// -------------------------------------------
async function checkJobs() {
  const now = new Date().toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo' });
  console.log(`\n[${now}] チェック開始`);

  const browser = await puppeteer.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox'], // GitHub Actions（Linux）で必須
  });

  try {
    const page = await browser.newPage();
    await page.setUserAgent(
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
    );

    // 両サイトから取得
    console.log('クラウドワークスにアクセス中...');
    const cwJobs = await fetchCrowdworks(page);
    console.log(`  → ${cwJobs.length} 件取得`);

    console.log('ランサーズにアクセス中...');
    const lancersJobs = await fetchLancers(page);
    console.log(`  → ${lancersJobs.length} 件取得`);

    // キーワードでフィルタリング
    const allJobs = [...cwJobs, ...lancersJobs];
    const matched = allJobs.filter((job) => matchesKeyword(job.title));

    // 重複チェック：すでに通知済みの案件を除く
    const notified = loadNotified();
    const newJobs = matched.filter((job) => !notified.has(job.link));

    console.log(`キーワードヒット: ${matched.length} 件 / うち新着: ${newJobs.length} 件`);

    if (newJobs.length === 0) {
      console.log('新しい案件はありません。LINE通知をスキップします。');
    } else {
      // ターミナルに表示
      console.log('\n=== 新着ヒット案件 ===\n');
      newJobs.forEach((job, index) => {
        console.log(`[${index + 1}] ${job.title}`);
        console.log(`    サイト    : ${job.source}`);
        console.log(`    キーワード: ${matchesKeyword(job.title)}`);
        console.log(`    URL      : ${job.link}`);
        console.log('');
      });

      // LINE に通知
      await sendLineNotification(newJobs);

      // 通知済みとして保存
      newJobs.forEach((job) => notified.add(job.link));
      saveNotified(notified);
      console.log(`通知済みリストに ${newJobs.length} 件を追加しました。`);
    }
  } catch (error) {
    console.error('エラーが発生しました:', error.message);
  } finally {
    await browser.close();
    console.log('チェック完了。');
  }
}

// このファイルを直接実行した場合のみ動かす
if (require.main === module) {
  checkJobs();
}

module.exports = { checkJobs };
