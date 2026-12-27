import * as d from './drive.mjs'
d.profile()
d.policy(d.ARM)
await d.step('fast path as this arm wants', async (n) => {
  await d.start()
  await d.openProject()
  await d.term().waitFor({ timeout: 30000 })
  await d.sleep(2000)
  await d.run('seq 1 1000')
  n.daemon = d.daemon().list
  n.on = await d.fastPath(n.daemon[0].pid)
})
await d.quit()
process.exit(0)
