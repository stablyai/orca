// Local opt-in smoke runner. Uses the desktop worker protocol and no model credentials.
const { randomUUID } = require('node:crypto')
const { serveJobs, postReceipt } = require('../../../../src/main/team/worker.ts')

const bots = [
  { localBotId: 'backend', displayName: '后端分析（模拟）' },
  { localBotId: 'qa', displayName: '测试设计（模拟）' }
]
const demo = {
  hostId: 'orca-team-simulator',
  list: () => bots,
  async execute(job, signal, progress) {
    await progress('running')
    signal.throwIfAborted()
    const name = bots.find((bot) => bot.localBotId === job.localBotId).displayName
    await postReceipt(job.run.runId, {
      resultId: randomUUID(),
      leaseId: job.leaseId,
      status: 'succeeded',
      text: `${name}收到任务，附带 ${job.context.length} 条上下文。\n${job.trigger.text.slice(0, 300)}`
    })
  }
}

module.exports = { demo }

if (require.main === module) {
  const controller = new AbortController()
  process.once('SIGINT', () => controller.abort())
  process.once('SIGTERM', () => controller.abort())
  console.log('Starting two simulated agents. Publish them from the team directory.')
  serveJobs(demo, controller.signal).catch((error) => {
    controller.abort()
    console.error(error)
    process.exitCode = 1
  })
}
