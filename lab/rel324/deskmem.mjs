/* METHOD.md of lab/mem, DESKTOP: one arm. */
import fs from 'node:fs'
import { spawnSync } from 'node:child_process'
import * as d from './drive.mjs'
const { step, run, sleep, must } = d, med = (a) => [...a].sort((x, y) => x - y)[a.length >> 1]
const quiet = (ms) => sleep(process.env.TRIAL ? ms / 10 : ms)
const read = (label, n) => { d.sh('sync'); const r = spawnSync('python3', ['-I', `${d.HERE}/../mem/smaps.py`, 'orca'], { encoding: 'utf8', maxBuffer: 1 << 28 }); fs.writeFileSync(`${d.OUT}/smaps-${label}.json`, r.stdout); n[label] = { daemon: d.brief().daemon, mb: d.daemon().list[0]?.mb } }
const output = async () => { const t = Date.now(); await run('seq 1 1000000', 60000); return Date.now() - t }
const F = { fatal: true }
d.profile(); d.policy(d.ARM)
await step('five terminals', async (n) => { await d.start(); await d.openProject(); await d.term().waitFor({ timeout: 30000 }); await sleep(2500); await d.clear(); n.daemon = d.wantArm(d.ARM); while ((await d.tabs().count()) < 5) await d.newTerminal(); await run('true') }, F)
await step('memory', async (n) => {
  await quiet(60000); read('idle', n); await quiet(330000); read('idle390', n); n.out = [await output(), await output(), await output()]; await quiet(10000); read('work10', n); await quiet(50000); read('work', n); await quiet(330000); read('work390', n)
  await d.quit(); await sleep(30000); read('closed', n); await d.start(); await d.openProject(); await d.term().waitFor({ timeout: 30000 }); await sleep(5000); await d.clear(); d.wantArm(d.ARM)
}, F)
await step('limits', async (n) => {
  const pid = d.daemon().list[0].pid, cg = fs.readFileSync(`/proc/${pid}/cgroup`, 'utf8').trim().split('::')[1], dir = `/sys/fs/cgroup${cg}`; n.scope = cg.split('/').at(-1)
  must(/orca-daemon/.test(n.scope), 'the daemon has no scope of its own'); n.current = Math.round(fs.readFileSync(`${dir}/memory.current`) / 1048576)
  const three = async () => med([await output(), await output(), await output()]); n.free = await three(); n.limits = []
  const oom = () => +/oom_kill (\d+)/.exec(fs.readFileSync(`${dir}/memory.events`, 'utf8'))[1]
  for (const mb of [128, 112, 96, 80, 72, 64, 56, 48, 40, 32, 24, 16, 12, 8]) {
    const r = { mb }; n.limits.push(r)
    try { const a = oom(); d.sh(`echo ${mb * 1048576} | sudo tee ${dir}/memory.max; echo 0 | sudo tee ${dir}/memory.swap.max`); await sleep(3000); r.out = await three(); r.oom = oom() - a; if (d.daemon().list[0]?.pid !== pid) r.bad = 'daemon gone'; else if (r.oom) r.bad = 'killed'; else if (r.out > n.free * 1.5 && r.out > n.free + 300) r.bad = 'output slow' } catch (e) { r.bad = String(e.message).slice(0, 160) }
    d.log('limit', r); if (r.bad) break
  }
  n.needMb = n.limits.filter((r) => !r.bad).at(-1)?.mb ?? null
})
await d.quit().catch(() => {})
