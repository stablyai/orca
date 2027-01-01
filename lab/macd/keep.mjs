// SCRATCH, CI only: RULE.txt KEEP. Does quitting and reopening the app keep the terminal service, with and without an open terminal?
import { cpSync, existsSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import * as m from './mac-app.mjs'

const { LAB, UD, WORK, say, verdict, sh, until, exact, alive, terms } = m
const NEW = process.env.NEW
const BASE = process.env.OLD
const ROUNDS = 3
const daemonLog = join(UD, 'logs', 'daemon.log')
const ledger = (pid) =>
  sh(`cat /private/tmp/.orca-daemon-*/terminals/${exact(pid)}.json 2>/dev/null`)
const count = (pid) => (ledger(pid) ? JSON.parse(ledger(pid)).terminals : 0)
// Nothing here runs on Bun, so its helper must never be fetched.
const nowhere = createServer((_, r) => r.writeHead(404).end())
await new Promise((ok) => {
  nowhere.listen(0, '127.0.0.1', ok)
})
m.serveHelper(`http://127.0.0.1:${nowhere.address().port}/none`)

const logLines = () =>
  existsSync(daemonLog) ? readFileSync(daemonLog, 'utf8').split('\n').filter(Boolean) : []

/** Quit and reopen, with what the service itself wrote in between. */
async function reopen(version, state, round) {
  const tag = `${version} ${state} ${round}`
  const before = await m.only('node')
  await delay(3000)
  const open = count(before.pid)
  const from = logLines().length
  const at = new Date().toISOString()
  await m.quit()
  await delay(4000)
  const afterQuit = alive(before.pid)
  const reopenedAt = new Date().toISOString()
  await m.open()
  const after = await m.only('node')
  await delay(3000)
  const row = {
    tag,
    terminals: open,
    quitAt: at,
    aliveAfterQuit: afterQuit,
    reopenedAt,
    before: before.pid,
    after: after.pid
  }
  say('KEEP', JSON.stringify(row))
  for (const line of logLines().slice(from)) {
    say('  service log:', line.slice(0, 400))
  }
  return { ...row, same: before.pid === after.pid }
}

async function rounds(version) {
  m.install(version)
  m.forget()
  await m.profile()
  m.policy(1000, true)
  await m.open()
  m.cli(['repo', 'add', '--path', WORK, '--json'])
  await m.term('first')
  for (let round = 0; round < ROUNDS; round++) {
    // The steps of the check that failed: the service is ended with the app closed, and the next start makes a new one.
    await m.quit()
    const [old] = m.daemons()
    if (old) {
      process.kill(exact(old.pid), 'SIGTERM')
      await until(() => !alive(old.pid), 20_000, 100)
    }
    m.forget()
    await m.open()
    const none = await reopen(version, 'no terminal', round)
    verdict(
      none.terminals === 0,
      `${none.tag}: UNANSWERED unless true: the service had no terminal`,
      none.terminals
    )
    await m.term('live')
    const shell = terms.live.pid
    const live = await reopen(version, 'live terminal', round)
    verdict(
      live.terminals > 0,
      `${live.tag}: UNANSWERED unless true: the service had a terminal`,
      live.terminals
    )
    verdict(
      live.same && live.aliveAfterQuit && alive(shell),
      `${live.tag}: same service, same shell`,
      `${live.before} ${live.after}, shell ${shell} ${alive(shell)}`
    )
    await m.same(live.tag)
  }
  await m.quit()
  rmSync(join(LAB, `logs-${version}`), { recursive: true, force: true })
  cpSync(join(UD, 'logs'), join(LAB, `logs-${version}`), { recursive: true })
}

for (const version of [BASE, NEW]) {
  say(`######## ${version}`)
  try {
    await rounds(version)
  } catch (error) {
    verdict(false, `${version}: the rows run`, error.stack)
  }
}
await m.stopEverything()
nowhere.close()
process.exit(m.failures() ? 1 : 0)
