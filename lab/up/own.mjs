// LAB ONLY. The build's own Node terminal service: on a fresh profile, or replacing an old one that has no live terminal.
import * as fs from 'node:fs'
import { join } from 'node:path'
import * as L from './lib.mjs'
import {
  text,
  lines,
  count,
  node,
  cmd,
  pick,
  clear,
  contents,
  terms,
  send,
  askPid,
  make,
  chatText,
  say1,
  dbErrors,
  gen
} from './steps.mjs'
const { say, sleep, j, need, until, alive } = L,
  { OLD, PREV, OUT } = process.env
const OUTPUTS = [
  ['s', 'slow', 'S'],
  ['p', 'paced', 'P'],
  ['h', 'heavy', 'H']
]
export async function ownService(round, spec) {
  // -long: the app stays closed until the fast terminal has surely passed the 2 MiB of output that is kept.
  const kind = spec.replace('-long', ''),
    long = kind !== spec
  // handold: the same takeover between two published versions, to compare with.
  const NEW = kind === 'handold' ? PREV : process.env.NEW
  const id = `${round}-${spec}`,
    r = {
      id,
      kind: spec,
      round: +round,
      os: `${process.platform}-${process.arch}`,
      steps: [],
      notes: {}
    },
    n = r.notes,
    o = new L.Orca(L.newProfile(id)),
    T = {},
    C = { replies: 0 }
  const at = (name) => join(o.x, `${name}.at`)
  // Any failed step ends the session: each one needs those before it.
  const step = async (name, f) => {
    const t = Date.now()
    try {
      const v = await f()
      r.steps.push({ name, ok: true, ms: Date.now() - t })
      say('PASS', id, name, j(v ?? '', 700))
      return v
    } catch (e) {
      r.steps.push({ name, ok: false, error: String(e.message ?? e).slice(0, 900) })
      await o.shot(`${id}-${name.replace(/\W+/g, '-').slice(0, 40)}`)
      throw e
    }
  }
  const service = () => {
    const d = o.daemons()
    need(d.length === 1 && d[0].kind === 'node' && d[0].app === NEW, `service ${j(d)}`)
    return {
      ...d[0],
      cmd: L.procs()
        .find((p) => p.pid === d[0].pid)
        ?.cmd?.slice(0, 300)
    }
  }
  const chat = async () => {
    const target = { kind: 'existing', worktree: `id:${o.wt}` }
    const prompt = { text: `hello from round ${id}`, delivery: 'submit' }
    const earlier = C.id
    await o.rpc('agent.launch', { agent: 'claude', target, surface: 'chat', prompt }, 90000)
    C.id = await until(
      'the chat is listed',
      async () => {
        const x = await o.rpc('agent.list', {})
        const all = (x.agents ?? x.items ?? x.conversations ?? []).filter(
          (y) => y.orcaSessionId && y.orcaSessionId !== earlier
        )
        return (all.find((y) => /chat|structured/.test(j(y))) ?? all[0])?.orcaSessionId
      },
      60000,
      700
    )
    await until(
      'its first answer',
      async () => (await chatText(o, C.id)).includes('Stub reply.'),
      90000,
      700
    )
    C.replies = 1
    await say1(o, C, 'second message')
  }
  const old = { idle326: OLD, idle327: PREV, hand326: OLD, hand327: PREV, handold: OLD }[kind]
  const hand = kind.startsWith('hand')
  try {
    if (hand) {
      await step(`${old} opens`, async () => {
        L.install(old)
        await o.open()
        await sleep(3000)
        await clear(o)
      })
    } else if (old) {
      const X = await step(`${old} runs a service with a chat and one terminal`, async () => {
        L.install(old)
        await o.open()
        await sleep(3000)
        await clear(o)
        const t = await make(o, 'a')
        await chat()
        n.old = o.daemons()
        need(n.old.length === 1 && n.old[0].kind === 'node' && n.old[0].app === old, j(n.old))
        need(!(await o.quit()).forced, 'the app did not quit')
        return t
      })
      await step(
        'this build opens with the old service, then its chat and terminal close',
        async () => {
          L.install(NEW)
          await o.open()
          await sleep(3000)
          await clear(o)
          need(
            (await askPid(o, X)) === X.pid && alive(n.old[0].pid),
            'the old service was not kept'
          )
          await o.rpc('agentSession.close', { sessionId: C.id })
          await o.rpc('terminal.closeAll', { worktree: `id:${o.wt}` })
          await until('no terminal', async () => !(await terms(o)).length && !alive(X.pid), 30000)
          const t = Date.now()
          n.service1 = await until('its own service', () => service(), 420000, 2000)
          n.replacedAfterMs = Date.now() - t
          need(!alive(n.old[0].pid), 'the old service still runs')
          need(!(await terms(o)).length, 'a terminal was opened, so it was not by itself')
          return [n.replacedAfterMs, n.service1]
        }
      )
    } else {
      await step('this build opens', async () => {
        L.install(NEW)
        await o.open()
        await sleep(3000)
        await clear(o)
      })
    }
    await step(hand ? 'five terminals, no chat' : 'five terminals and a chat', async () => {
      for (const k of ['a', 'b', 's', 'p', 'h']) {
        T[k] = await make(o, k)
      }
      need(o.version === (hand ? old : NEW), `version ${o.version}`)
      if (hand) {
        n.old = o.daemons()
        need(n.old.length === 1 && n.old[0].kind === 'node' && n.old[0].app === old, j(n.old))
      } else {
        n.service1 ??= service()
      }
      await send(o, T.a, `clear; ${cmd(node, gen, 'fixed', o.x)}`)
      if (!hand) {
        await chat()
      }
      for (const [k, name] of OUTPUTS) {
        await send(o, T[k], cmd(node, gen, name, o.x))
      }
      await pick(o, T.h.tabId)
      await until('all write', () => count(at('slow')) > 5 && count(at('heavy')) > 6000, 30000)
    })
    await step(
      hand ? 'closed, this build put in place, opened' : 'the app closes and opens again',
      async () => {
        if (!hand) {
          const running = service()
          need(running.pid === n.service1.pid, `another service: ${j(running)}`)
        }
        n.atQuit = Object.fromEntries(OUTPUTS.map(([, name]) => [name, count(at(name))]))
        need(!(await o.quit()).forced, 'the app did not quit')
        if (hand) {
          L.install(NEW)
        }
        await sleep(long ? 75000 : 3000)
        n.atOpen = Object.fromEntries(OUTPUTS.map(([, name]) => [name, count(at(name))]))
        need(
          OUTPUTS.every(([, name]) => n.atOpen[name] > n.atQuit[name]),
          `output stopped while the app was closed ${j(n)}`
        )
        await o.open()
        const rows = o.page
          .locator(`.terminal-pane-root[data-terminal-tab-id="${T.h.tabId}"] .xterm-rows`)
          .first()
        await until(
          'the fast terminal is drawn',
          async () => /H\d+#/.test(await rows.innerText({ timeout: 2000 })),
          30000,
          50
        )
        n.drawn = count(at('heavy'))
        await sleep(700)
        fs.writeFileSync(join(o.x, 'heavy.stop'), '')
        await sleep(8000)
        await clear(o)
        need(o.version === NEW, `version ${o.version}`)
        if (hand) {
          n.service1 = service()
          need(!alive(n.old[0].pid), 'the old service still runs')
        }
        n.service2 = service()
        need(n.service2.pid === n.service1.pid, `another service: ${j(n.service2)}`)
        return n.service2
      }
    )
    await step('the same shells answer', async () => {
      for (const k of ['a', 'b']) {
        const p = alive(T[k].pid) && (await askPid(o, T[k]))
        need(p === T[k].pid, `shell ${k} was ${T[k].pid}, answers ${p}`)
      }
      for (const k of ['s', 'p', 'h']) {
        need(alive(T[k].pid), `shell ${k} ${T[k].pid} is gone`)
      }
    })
    await step('no line lost or repeated', async () => {
      n.lines = {}
      for (const [k, name, tag] of OUTPUTS) {
        fs.writeFileSync(join(o.x, `${name}.stop`), '')
        const f = join(o.x, `${name}.last`)
        const last = await until(`${name} ends`, () => text(f) && JSON.parse(text(f)), 60000)
        await sleep(3000)
        const got = (await contents(o, T[k].tabId)).lines.map((l) => l[0])
        fs.writeFileSync(join(OUT, `${id}-${name}.txt`), got.join('\n'))
        const w = lines(got, tag)
        n.lines[name] = {
          ...w,
          written: last.n,
          atQuit: n.atQuit[name],
          atOpen: n.atOpen[name],
          coversSwitch: w.first <= (name === 'heavy' ? n.drawn : n.atQuit[name])
        }
      }
      const bad = Object.values(n.lines).some(
        (w) =>
          w.missing ||
          w.repeated ||
          w.backward ||
          w.last !== w.written ||
          w.end !== w.written ||
          !w.coversSwitch
      )
      need(!bad, j(n.lines))
      return n.lines
    })
    await step('old contents, chat history and a new answer', async () => {
      const d = await contents(o, T.a.tabId)
      const kept = d.lines.filter((l) => /^fixed \d+ 日本 café$/.test(l[0])).length
      need(kept === 300, `${kept} of 300 lines`)
      if (hand) {
        await chat()
      } else {
        const s = await until(
          'history',
          async () => {
            const x = await chatText(o, C.id)
            return x.includes('second message') && x
          },
          60000,
          700
        )
        need(s.includes(`hello from round ${id}`), 'the first message is gone')
        need(s.split('Stub reply.').length - 1 === C.replies, 'the number of answers changed')
        await say1(o, C, 'message after')
      }
      T.n = await make(o, 'n')
    })
    await step('the app quits and leaves only its service', async () => {
      need(!(await o.quit()).forced, 'the app did not quit')
      await sleep(20000)
      n.services = o.daemons()
      // After a takeover the host that owns the moved shells is still the old service's child, not the new one's.
      const all = L.procs()
      let host = all.find((p) => p.pid === all.find((q) => q.pid === T.a.pid)?.ppid)
      if (/\/login /.test(host?.cmd ?? '')) {
        host = all.find((p) => p.pid === host.ppid)
      }
      const moved = new Set(/orca-terminal-host/.test(host?.cmd ?? '') ? [host.pid] : [])
      for (let size = -1; size !== moved.size;) {
        size = moved.size
        all.filter((p) => moved.has(p.ppid)).forEach((p) => moved.add(p.pid))
      }
      n.host = host && { pid: host.pid, ppid: host.ppid, cmd: host.cmd?.slice(0, 200) }
      n.leftover = o.leftover().filter((p) => !moved.has(p.pid))
      need(n.services.length === 1 && n.services[0].pid === n.service1.pid, j(n.services))
      need(!n.leftover.length, j(n.leftover))
    })
  } catch (e) {
    r.stopped = String(e.message ?? e).slice(0, 400)
    say('STOPPED', id, String(e.stack ?? e).slice(0, 1500))
  } finally {
    n.errors = dbErrors(o)
    fs.writeFileSync(join(OUT, `${id}-app.log`), o.log.slice(-3e6))
    o.destroy()
    fs.writeFileSync(join(OUT, `${id}.json`), JSON.stringify(r, null, 1))
    await sleep(2000)
  }
  say('SESSION', id, r.steps.filter((s) => s.ok).length, 'of', r.steps.length, r.stopped ?? '')
}
