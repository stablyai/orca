// LAB ONLY. FAMILY=ssh-node|serve-node ARMS=a,b node session.mjs <memory|delay|overlap> <shape> <out.jsonl>   see RULE.md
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
const SHAPES = {
  scripted: {
    begin: async (x) => {
      await say(x)
      await say(x)
    },
    more: errands
  },
  chats: {
    begin: async (x) => {
      while (x.chats.length < 6) {
        await openChat(x)
      }
    },
    more: async (x) => {
      for (const id of x.chats) {
        await say(x, id)
      }
    }
  },
  // A log that never stops, about 100 lines a second.
  steady: {
    begin: async (x) => {
      const log = await x.term()
      log.type(
        'while :; do seq -f "build step %g finished without a warning" 1 20; sleep 0.2; done\r'
      )
      await say(x)
    },
    more: errands
  },
  many: {
    begin: async (x) => {
      x.places = []
      for (let i = 0; i < 20; i++) {
        const made = await x.rpc('worktree.create', { repo: x.repoId, name: `place-${i}` }),
          sel = `id:${made.worktree.id}`,
          t = await x.term(sel)
        x.places.push({ sel, t })
        await output(x, t, 5000)
        await visit(x, sel)
      }
    },
    more: async (x) => {
      for (const { sel, t } of x.places) {
        await output(x, t, 20000)
        await visit(x, sel)
      }
      await say(x)
    }
  }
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
async function session() {
  const from = performance.now(),
    until = (m) => sleep(Math.max(0, m * MIN - (performance.now() - from)))
  let on = true
  const watch = (async () => {
    while (on) {
      for (const v of shuffle(V)) {
        const x = S[v]
        put({
          op: 'at',
          v,
          min: +((performance.now() - from) / MIN).toFixed(2),
          server: usage(x.c.pid),
          daemon: usage(x.daemon),
          cpu: x.cpu()
        })
      }
      await sleep(MIN / 2)
    }
  })()
  const mark = (op) =>
    oneByOne((x, v) =>
      put({ op, v, server: usage(x.c.pid), daemon: usage(x.daemon), cpu: x.cpu() })
    )
  await until(4)
  await mark('start')
  await oneByOne(attach)
  const probes = KIND === 'delay' ? V.map((v) => [v, probe(S[v], () => on, 300, 300)]) : []
  await oneByOne(SHAPES[SHAPE].begin)
  await mark('chat now')
  await until(26)
  await mark('chat')
  await oneByOne(SHAPES[SHAPE].more)
  await mark('work now')
  await until(48)
  await mark('work')
  await until(70)
  await mark('long')
  on = false
  await watch
  for (const [v, p] of probes) {
    await p.end()
    put({ op: 'delays', v, keys: p.keys, asks: p.asks })
  }
  await each((x, v) => put({ op: 'trims', v, list: trims(x) }))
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
  await (KIND === 'overlap' ? overlap() : session())
} catch (e) {
  console.log('FAILED', e.stack.slice(0, 600))
  put({ op: 'failed', v: 'all', err: e.message.slice(0, 300) })
  code = 1
}
await reap()
done(from)
process.exit(code)
