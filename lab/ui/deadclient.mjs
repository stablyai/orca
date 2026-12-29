/* oxlint-disable eslint/curly, no-await-in-loop -- throwaway lab driver, never merged */
import fs from 'node:fs'
import { execFileSync } from 'node:child_process'
import { app, hx, hostState, sleep, must, log, OUT } from './lib.mjs'
import { inServer } from './inside.mjs'
import * as ui from './ui.mjs'
/** The whole app stands still during a flood: its connection stays open but nothing is acknowledged or answered. */
export async function deadClient(n) {
  const tree = () => {
    const all = execFileSync('ps', ['-eo', 'pid=,ppid='], { encoding: 'utf8' }).trim().split('\n').map((l) => l.trim().split(/\s+/).map(Number))
    const out = [app.child.pid]
    for (const pid of out) for (const [c, parent] of all) if (parent === pid && !out.includes(c)) out.push(c)
    return out
  }
  const links = () => hx('h1', "ss -Htn state established 'sport = :6800'", { ok: false, user: 'root' }).split('\n').filter(Boolean).map((l) => l.trim().split(/\s+/).slice(0, 2).map(Number))
  const read = () => {
    const s = inServer('h1')
    if (s.error) return { error: s.error }
    return {
      streams: (s.stream ?? []).map((x) => ({ queued: x.ackPendingOutputBytes, holdback: x.ackPendingHoldbackBytes, inFlight: x.ackInFlightBytes, holds: x.ackPendingOutputOverflowed, repeats: x.recoveryRepeats })),
      connections: (s.connection ?? []).map((x) => [x.closed, x.streams, x.ackTotalInFlightBytes])
    }
  }
  await ui.newTerminal()
  await ui.run('h1', 'true')
  const id = `d${Date.now().toString(36)}`
  const { serverPid, serverMb } = hostState('h1')
  Object.assign(n, { serverMb, linksBefore: links(), reads: [] })
  must(n.linksBefore.length > 0, 'no connection to the server')
  await ui.type(`timeout 100 sh -c 'while :; do seq 1 1000000; done'; echo over-${id}-$((40+2))`)
  await sleep(3000)
  const pids = tree()
  const t = Date.now()
  try {
    for (const pid of pids) process.kill(pid, 'SIGSTOP')
    await sleep(300)
    n.stopped = pids.map((pid) => fs.readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1][0]).join('')
    for (let i = 0; Date.now() - t < 150000; i++) {
      const l = links()
      const r = { at: Date.now() - t, links: l }
      if (i % 3 === 0 && i < 13) Object.assign(r, read())
      n.reads.push(r)
      if (!l.length) { n.closedAfterMs = Date.now() - t; break }
      await sleep(4000)
    }
    await sleep(2000)
    n.after = read()
    n.serverMbAfter = hostState('h1').serverMb
    n.sameServer = hostState('h1').serverPid === serverPid
  } finally {
    for (const pid of pids.toReversed()) try { process.kill(pid, 'SIGCONT') } catch {}
    fs.writeFileSync(`${OUT}/dead-client.json`, JSON.stringify(n, null, 1))
  }
  n.backAgain = await ui.see(new RegExp(`over-${id}-42`), 120000).then(() => true, (e) => e.message.slice(0, 200))
  log('dead client', n)
  must(/^T+$/.test(n.stopped), `the app was not stopped: ${n.stopped}`)
  const seen = n.reads.flatMap((r) => r.streams ?? [])
  must(seen.some((s) => s.holds && s.queued > 0), 'no stream was seen holding output')
  n.mostQueued = Math.max(...seen.map((s) => s.queued ?? 0))
  must(n.mostQueued <= 256 * 1024 + 64 * 1024, `the queue grew to ${n.mostQueued}`)
  must(n.closedAfterMs, 'the connection was never closed')
  must(n.sameServer, 'not the same server')
}
