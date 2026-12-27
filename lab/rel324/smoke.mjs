import * as d from './drive.mjs'
d.profile()
d.policy(d.ARM)
await d.step('start', async (n) => {
  await d.start()
  await d.openProject()
  await d.term().waitFor({ timeout: 30000 })
  await d.sleep(2000)
  n.shell = await d.run('true')
  n.daemon = d.wantArm(d.ARM)
  n.log = d.daemonLines()
  n.tabs = await d.tabs().count()
})
await d.step('dump', async (n) => {
  await d.run(`clear; python3 ${d.HERE}/fixture.py`)
  const c = await d.cells()
  d.save('fixture', c)
  n.lines = c.lines.length
  n.first = c.lines.slice(0, 4)
})
await d.shot('end')
await d.quit()
d.log(d.brief())
process.exit(0)
