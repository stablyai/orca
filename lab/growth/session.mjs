// LAB ONLY. FAMILY=ssh-node|serve-node ARMS=a,b node session.mjs <replay|overlap> <cell>-<clients> <out.jsonl>   see RULE.md
import * as fs from 'node:fs'
import { cpus } from 'node:os'
import { join } from 'node:path'
import {
  KIND,
  SHAPE,
  MIN,
  V,
  S,
  sleep,
  read,
  put,
  done,
  shuffle,
  reap,
  place,
  boot,
  attach,
  openChat,
  say
} from './server.mjs'
import { usage } from './work.mjs'
const output = async (x, t, lines) => {
  const m = `E${++x.mark}ND`,
    w = t.until(m)
  t.type(`seq 1 ${lines}; echo E""${x.mark}ND\r`)
  await w
}
const visit = async (x, sel) => {
  await x.rpc('git.status', { worktree: sel })
  await x.rpc('worktree.list', {})
  await x.rpc('session.tabs.listAll', null)
}
// Output in every terminal, terminals that come and go, and one more chat turn.
const errands = async (x) => {
  for (let i = 0; i < 5; i++) {
    for (const t of [x.t1, x.t2, x.t3, x.t4]) {
      await output(x, t, 60000)
    }
    const t = await x.term()
    await sleep(300)
    await x.rpc('terminal.close', { terminal: t.handle })
    await x.rpc('worktree.list', {})
  }
  await say(x)
}
// Each arm's own clock of keys and requests; every sample keeps when it began.
const probe = (x, on, gapKey, gapAsk) => {
  const keys = [],
    asks = []
  const typed = (async () => {
    x.pt ??= await x.term()
    x.pt.type('cat >/dev/null\r')
    await sleep(500)
    while (on()) {
      const w = x.pt.until('k', 30000),
        at = Date.now(),
        t = performance.now()
      x.pt.type('k')
      await w
      keys.push([at, +(performance.now() - t).toFixed(2)])
      await sleep(gapKey * (0.75 + Math.random() / 2))
    }
    x.pt.type('\x03')
  })()
  const asked = (async () => {
    while (on()) {
      const at = Date.now(),
        t = performance.now()
      await x.rpc('worktree.list', {})
      asks.push([at, +(performance.now() - t).toFixed(2)])
      await sleep(gapAsk * (0.75 + Math.random() / 2))
    }
  })()
  return { keys, asks, end: () => Promise.all([typed, asked]) }
}
const trims = (x) =>
  read(join(x.base, 'trim.log'))
    .split('\n')
    .filter(Boolean)
    .map((l) => l.split(' '))
    .map(([p, kind, ...q]) => [
      +p === x.c.pid ? 'server' : +p === x.daemon ? 'daemon' : `other ${p}`,
      kind,
      ...q.map(Number)
    ])
const each = (run) => Promise.all(shuffle(V).map((v) => run(S[v], v)))
const oneByOne = async (run) => {
  for (const v of shuffle(V)) {
    await run(S[v], v)
  }
}
// lab/growth/RULE.md: the cell's work on the server while a recording's messages arrive at their recorded times.
const CELLS = {
  quiet: { answers: [0, 1] },
  chat: { answers: [6, 6] },
  steady: { answers: [0, 1], log: true },
  many: { answers: [0, 0], places: 8 },
  bursts: { answers: [0, 0] }
}
async function replay() {
  const [act, clients] = SHAPE.split('-'),
    cell = CELLS[act],
    line = JSON.parse(read(join(import.meta.dirname, process.env.TIMELINE))),
    ends = +(process.env.END ?? 60)
  let on = true
  const mark = (op, v) => {
    const x = S[v]
    put({
      op,
      v,
      min: +((Date.now() - x.t0) / MIN).toFixed(3),
      at: Date.now(),
      server: usage(x.c.pid),
      daemon: usage(x.daemon),
      cpu: x.cpu()
    })
  }
  const one = async (x, v) => {
    const until = (m) => sleep(Math.max(0, x.t0 + m * MIN - Date.now())),
      watch = (async () => {
        for (let i = 0; on && i <= ends * 4; i++) {
          await until(i / 4)
          mark('at', v)
        }
      })(),
      waiting = []
    await attach(x)
    if (cell.log) {
      const log = await x.term()
      log.type(
        'while :; do seq -f "build step %g finished without a warning" 1 20; sleep 0.2; done\r'
      )
    }
    const typed = await x.term()
    typed.type('cat >/dev/null\r')
    const messages = (async () => {
      let keyed = Promise.resolve()
      for (const [ms, kind] of line) {
        const due = x.t0 + (ms * MIN) / 60000
        // The connecting desktop's own messages came before this one's terminals exist.
        if (due < Date.now() - 1000) {
          continue
        }
        await sleep(Math.max(0, due - Date.now()))
        if (kind === 'key') {
          keyed = keyed.then(async () => {
            const w = typed.until('k', 30000),
              began = x.clock()
            typed.type('k')
            await w
            put({ op: 'key', v, at: began, ms: +(x.clock() - began).toFixed(2) })
          })
          waiting.push(keyed)
        } else {
          waiting.push(
            kind === 'poll' ? x.rpc('status.get', null, true) : x.rpc('worktree.list', {})
          )
        }
      }
    })()
    const work = async (turn) => {
      for (let c = 0; c < +clients; c++) {
        if (turn === 0 && c > 0) {
          await openChat(x)
        }
        for (let i = 0; i < cell.answers[turn]; i++) {
          await say(x, x.chats[c])
        }
      }
      for (let i = 0; i < (cell.places ?? 0); i++) {
        const made =
          turn === 0 ? await x.rpc('worktree.create', { repo: x.repoId, name: `place-${i}` }) : null
        x.places = [...(x.places ?? []), ...(made ? [`id:${made.worktree.id}`] : [])]
        if (made) {
          await output(x, await x.term(x.places[i]), 5000)
        }
        await visit(x, x.places[i])
      }
    }
    await until(4)
    await work(0)
    await until(24)
    await work(1)
    await until(ends)
    await messages
    await Promise.all(waiting)
    on = false
    await watch
    put({ op: 'sent', v, list: x.sent })
    put({ op: 'trims', v, list: trims(x) })
    put({ op: 'over', v, t0: x.t0 })
  }
  await each(one)
}
// Forced hand-backs after real garbage, or a sham moment, while keys and requests run without a pause.
async function overlap() {
  await sleep(2000)
  await oneByOne(attach)
  for (let i = 0; i < +(process.env.POKES ?? 60); i++) {
    for (const v of shuffle(V)) {
      const x = S[v],
        kind = process.env.POKE ?? (Math.random() < 0.5 ? 't' : 's')
      await openChat(x)
      await say(x)
      await say(x)
      await errands(x)
      await sleep(20000)
      let on = true
      const p = probe(x, () => on, 4, 4)
      await sleep(1500 + Math.random() * 500)
      fs.writeFileSync(join(x.base, 'fifo'), kind)
      await sleep(1500)
      on = false
      await p.end()
      put({
        op: 'poke',
        v,
        i,
        trim: trims(x).findLast((q) => q[1] !== 'own'),
        keys: p.keys,
        asks: p.asks
      })
    }
  }
}
let code = 0
put({
  op: 'job',
  kind: KIND,
  shape: SHAPE,
  cpu: cpus()[0].model,
  cores: cpus().length,
  at: Date.now()
})
const from = Date.now()
try {
  place()
  for (const v of shuffle(V)) {
    const x = await boot(v)
    put({ op: 'up', v, ...x.note, code: x.code, pid: x.c.pid, dpid: x.daemon })
  }
  await (KIND === 'overlap' ? overlap() : replay())
} catch (e) {
  console.log('FAILED', e.stack.slice(0, 600))
  put({ op: 'failed', v: 'all', err: e.message.slice(0, 300) })
  code = 1
}
await reap()
done(from)
process.exit(code)
