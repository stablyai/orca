/* oxlint-disable eslint/curly -- throwaway lab driver, never merged */
// LAB ONLY. The server's memory by type; the server's own side is src/main/memory/lab-memory-probe.ts of the scratch build.
import { spawnSync } from 'node:child_process'
import { hx, OUT, until, sleep, log, quit, hostState, bunMode } from './lib.mjs'
const DIR = '/tmp/orca-mem',
  root = { user: 'root' }
const STAGES = {
  'four terminals, 60 s': 'first',
  'chat: first answer': 'chat',
  'four terminals and a chat, quiet minutes': 'quiet',
  'quiet minutes after work': 'work'
}
let n = 0
export function setup() {
  hx('h1', `mkdir -p ${DIR}; cp /opt/lab/* ${DIR}/; chmod -R 777 ${DIR}`, root)
  hx(
    'h1',
    `/opt/labnode/node -e 'require("${DIR}/mem.node").info("/tmp/try.xml")' && grep -q '<system' /tmp/try.xml`
  )
}
/** Every 2 s: private memory and processor time, so a hand-back and what it waited for can be seen. */
export function watch(pid) {
  spawnSync('docker', [
    'exec',
    '-d',
    '-u',
    'root',
    'h1',
    'bash',
    '-c',
    `while [ -d /proc/${pid} ]; do echo "$(date +%s) $(awk '/^Private_Dirty/{print $2}' /proc/${pid}/smaps_rollup) $(cut -d' ' -f14,15 /proc/${pid}/stat)"; sleep 2; done > ${DIR}/time.log`
  ])
}
async function ask(what, name) {
  const pid = hostState('h1').serverPid,
    id = ++n
  hx(
    'h1',
    `cat /proc/${pid}/smaps > ${DIR}/${id}.before.smaps; echo '${id} ${what} ${pid}' > ${DIR}/ask.new; chmod 666 ${DIR}/ask.new; mv ${DIR}/ask.new ${DIR}/ask`,
    root
  )
  await until(
    `memory ${id} ${what}`,
    () => hx('h1', `ls ${DIR}/${id}.${pid}.0.json`, { ok: false }),
    what === 'snapshot' ? 120000 : 30000
  )
  // The workers look once a second; Bun's allocator returns pages a little later.
  await sleep(4000)
  if (!bunMode) hx('h1', `test -s ${DIR}/${id}.${pid}.0.xml`)
  hx(
    'h1',
    `cat /proc/${pid}/smaps > ${DIR}/${id}.after.smaps; echo '${id} ${what} ${pid} ${name}' >> ${DIR}/asked`,
    root
  )
}
export async function stage(step, notes) {
  const name = STAGES[step]
  if (!name) return
  await ask('read', name)
  if (process.env.STOP !== name) return
  for (const what of ['trim', 'gc', 'trim', ...(bunMode ? [] : ['snapshot'])]) await ask(what, name)
  notes.stopped = name
  hx('h1', `cd ${DIR} && ls -la && { tar -czf /tmp/mem.tgz . || [ $? = 1 ]; }`, root)
  spawnSync('docker', ['cp', 'h1:/tmp/mem.tgz', `${OUT}/mem.tgz`])
  log('stopped at', name)
  await quit()
  process.exit(0)
}
