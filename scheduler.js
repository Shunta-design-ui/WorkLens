require('dotenv').config();
const cron = require('node-cron');
const { checkJobs } = require('./index');

console.log('スケジューラーを起動しました。15分ごとに案件をチェックします。');
console.log('停止するには Ctrl + C を押してください。\n');

// 起動時に即1回実行
checkJobs();

// 15分ごとに実行（例：0分・15分・30分・45分）
cron.schedule('*/15 * * * *', () => {
  checkJobs();
});
