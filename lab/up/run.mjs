// LAB ONLY. One round of lab/up/RULE.md: node run.mjs <round> <control|upgrade|reverse ...>
import * as fs from 'node:fs'
import { join } from 'node:path'
import * as L from './lib.mjs'
import { dump } from './inside.mjs'
import { readTrace } from './trace.mjs'
const { say, sleep, j, need, until, alive, WIN, Orca } = L,
  { OLD, NEW, OUT } = process.env
const [round, ...kinds] = process.argv.slice(2)
const text = (f) => {
  try {
    return fs.readFileSync(f, 'utf8').trim()
  } catch {
    return ''
  }
}
/** Numbered lines of one kind: which are absent, repeated or out of order between the first and the last kept one. */
const lines = (all, tag) => {
  const n = all
    .map((l) => new RegExp(`^${tag}(\\d+)# abcdefghijklmnopqrstuvwxyz$`).exec(l)?.[1])
    .filter(Boolean)
    .map(Number)
  const other = all.filter(
    (l) => l.trim() && !new RegExp(`^${tag}\\d+# [a-z]+$`).test(l) && !l.startsWith(`${tag}-END`)
  ).length
  const seen = new Set(n),
    first = Math.min(...n),
    last = Math.max(...n)
  let missing = 0
  for (let i = first; i <= last; i++) {
    if (!seen.has(i)) {
      missing++
    }
  }
  return {
    first,
    last,
    kept: n.length,
    missing,
    repeated: n.length - seen.size,
    backward: n.filter((v, i) => i && v < n[i - 1]).length,
    other,
    end: +(all.map((l) => new RegExp(`^${tag}-END-(\\d+)#`).exec(l)?.[1]).find(Boolean) ?? 0)
  }
}
{
  // The checker must see one lost and one doubled line.
  const g = Array.from({ length: 50 }, (_, i) => `P${i + 1}# abcdefghijklmnopqrstuvwxyz`)
  need(
    lines(g, 'P').missing === 0 &&
      lines(g.toSpliced(20, 1), 'P').missing === 1 &&
      lines(g.toSpliced(20, 0, g[20]), 'P').repeated === 1,
    'line checker is blind'
  )
}
/** A count another process is rewriting; an empty read is tried again. */
const count = (f) => {
  for (const end = Date.now() + 1500; Date.now() < end;) {
    const v = +text(f)
    if (v) {
      return v
    }
  }
  return 0
}
// The hosted Intel Mac can't start the app in time beside a terminal that prints without pause.
const LIGHT = process.platform === 'darwin' && process.arch === 'x64'
const node = process.execPath,
  gen = join(L.HERE, 'gen.cjs')
const cmd = (...a) => (WIN ? '& ' : '') + a.map((x) => `"${x}"`).join(' ')
const pick = async (o, tabId) => {
  const t = o.page.locator(`[data-testid="sortable-tab"][data-tab-id="${tabId}"]`).first()
  await t.click({ timeout: LIGHT ? 90000 : 10000 })
  await o.page
    .locator(`.terminal-pane-root[data-terminal-tab-id="${tabId}"] .xterm`)
    .first()
    .waitFor()
  await sleep(900)
}
const clear = async (o) => {
  for (
    let i = 0;
    i < 4 && (await o.page.locator('[role=dialog]:visible, [role=alertdialog]:visible').count());
    i++
  ) {
    await o.page.keyboard.press('Escape')
    await sleep(300)
  }
}
const contents = async (o, tabId) => {
  await clear(o)
  await pick(o, tabId)
  return until(
    'a readable terminal',
    async () => {
      const d = await dump(o.page)
      return d.lines.length && d
    },
    20000,
    500
  )
}
const terms = async (o) => (await o.rpc('terminal.list', {})).terminals
const handle = async (o, T) =>
  (
    await until(
      `terminal ${T.name}`,
      async () => (await terms(o)).find((x) => x.tabId === T.tabId),
      30000
    )
  ).handle
const send = async (o, T, t) =>
  o.rpc('terminal.send', { terminal: await handle(o, T), text: t, enter: true })
const pidCmd = (f) => (WIN ? `$PID | Out-File -Encoding ascii "${f}"` : `echo $$ > "${f}"`)
const askPid = async (o, T) => {
  const f = join(o.x, `${T.name}.pid`)
  fs.rmSync(f, { force: true })
  await send(o, T, pidCmd(f))
  return until(`${T.name} answers`, () => +text(f), 30000)
}
const make = async (o, name) => {
  const { terminal } = await o.rpc(
    'terminal.create',
    {
      worktree: `id:${o.wt}`,
      title: name,
      focus: true,
      presentation: 'focused',
      ...(WIN ? { shell: 'powershell.exe' } : {})
    },
    60000
  )
  const T = { name }
  T.tabId =
    terminal.tabId ??
    (await until(
      'its tab',
      async () => (await terms(o)).find((x) => x.handle === terminal.handle)?.tabId
    ))
  await sleep(WIN ? 4000 : 1500)
  T.pid = await askPid(o, T)
  return T
}
const vault = async (o) => {
  const status = await until(
    'search index is ready',
    async () => {
      const s = await o.rpc('aiVault.searchStatus', {})
      o.lastStatus = s
      return /current|ready|idle/.test(j(s)) && !/"(indexing|building)":true/.test(j(s)) && s
    },
    120000,
    1500
  ).catch((e) => ({ error: e.message, last: o.lastStatus }))
  const r = await o.rpc('aiVault.listSessions', { unlimited: true, force: true }, 120000),
    all = r.sessions ?? r.result?.sessions ?? []
  const row = (s) => [
    s.agent,
    s.sessionId,
    s.title,
    s.messageCount,
    s.totalTokens,
    s.cwd,
    s.branch,
    s.model
  ]
  const list = all
    .filter((s) => !/hello from round/.test(j(s)))
    .map(row)
    .sort((a, b) => (j(a) < j(b) ? -1 : 1))
  const search = {}
  for (const q of ['daemon', '検索', 'useAppStore', 'spool replay', 'café']) {
    const x = await o.rpc(
      'aiVault.searchSessions',
      { query: q, scope: 'all', freshness: 'wait-until-current', limit: 50 },
      120000
    )
    search[q] = (x.results ?? x.sessions ?? x.hits ?? []).map((h) => [
      h.agent ?? h.session?.agent,
      h.sessionId ?? h.session?.sessionId,
      h.title ?? h.session?.title,
      h.score
    ])
  }
  return { status, list, search, chats: all.length - list.length }
}
const chatText = async (o, id) => j(await o.rpc('agent.read', { id, limit: 50 }), 1e6)
const say1 = async (o, C, t) => {
  await o.rpc('agent.send', { id: C.id, text: t }, 60000)
  await until(
    `the chat answers ${t}`,
    async () => {
      const s = await chatText(o, C.id)
      return s.includes(t) && s.split('Stub reply.').length - 1 > C.replies
    },
    90000,
    700
  )
  C.replies = (await chatText(o, C.id)).split('Stub reply.').length - 1
}
const LINES = WIN || LIGHT ? 300000 : 1000000
/** Milliseconds until the last line of a burst is drawn, five times after one for warming up. */
const speed = async (o, T) => {
  const out = []
  for (let i = 0; i < 6; i++) {
    const mark = `${Date.now()}`
    await pick(o, T.tabId)
    const s = Date.now()
    await send(o, T, `clear; ${cmd(node, gen, 'burst', o.x, LINES, mark)}`)
    await until(
      'the burst is drawn',
      async () =>
        (
          await o.page
            .locator(`.terminal-pane-root[data-terminal-tab-id="${T.tabId}"] .xterm-rows`)
            .first()
            .innerText()
        )
          .replaceAll('\u00a0', ' ')
          .includes(`B-END-${LINES}#${mark}`),
      240000,
      25
    )
    out.push(Date.now() - s)
    await sleep(800)
  }
  return out.slice(1)
}
const dbErrors = (o) =>
  [
    ...new Set(
      `${o.log}\n${
        fs.existsSync(join(o.ud, 'logs'))
          ? fs
              .readdirSync(join(o.ud, 'logs'), { recursive: true })
              .filter((f) => f.endsWith('.log'))
              .map((f) => text(join(o.ud, 'logs', f)).slice(-2e6))
              .join('\n')
          : ''
      }`
        .split('\n')
        .filter((l) =>
          /SQLITE_|malformed|quarantin|newer version of Orca|database disk image|schema.{0,30}(newer|unsupported)|unhandled|uncaught/i.test(
            l
          )
        )
        .map((l) => l.replace(/^[\d:.TZ\s[\]-]+/, '').slice(0, 260))
    )
  ].slice(0, 20)
async function session(spec) {
  // q-<kind>: the same up to the check of the fast terminal, and each start is equally cold.
  const quick = /^[qt]u?-/.test(spec),
    up = /^[qt]u-/.test(spec),
    kind = spec.replace(/^[qt]u?-/, '')
  const id = `${round}-${spec}`,
    r = {
      id,
      kind,
      round: +round,
      os: `${process.platform}-${process.arch}`,
      steps: [],
      notes: {}
    },
    n = r.notes
  const step = async (name, f, fatal) => {
    const t = Date.now()
    try {
      let late
      const v = await Promise.race([
        f(),
        new Promise((_, no) => {
          late = setTimeout(
            () => {
              if (process.platform === 'darwin') {
                L.sh('/usr/sbin/screencapture', ['-x', join(OUT, `${id}-screen.png`)])
              }
              no(new Error(`no end after 8 minutes; ${o.log.slice(-500)}`))
            },
            LIGHT ? 1200000 : 480000
          )
        })
      ]).finally(() => clearTimeout(late))
      r.steps.push({ name, ok: true, ms: Date.now() - t })
      say('PASS', id, name, j(v ?? '', 700))
      return v
    } catch (e) {
      r.steps.push({ name, ok: false, error: String(e.message ?? e).slice(0, 900) })
      say('FAIL', id, name, String(e.stack ?? e).slice(0, 1500))
      await o.shot(`${id}-${name.replace(/\W+/g, '-').slice(0, 40)}`)
      if (fatal) {
        throw e
      }
    }
  }
  const [first, second] = {
    control: [OLD, OLD],
    upgrade: [OLD, NEW],
    reverse: [NEW, OLD],
    newnew: [NEW, NEW],
    prev: [process.env.PREV, OLD],
    before: [OLD, process.env.BEFORE],
    beforerev: [process.env.BEFORE, OLD],
    mup: [OLD, process.env.MAINLAB],
    fup: [OLD, process.env.FIXLAB],
    frev: [process.env.FIXLAB, OLD],
    ffix: [process.env.FIXLAB, process.env.FIXLAB]
  }[kind]
  const o = new Orca(L.newProfile(id)),
    T = {},
    C = { replies: 0 }
  // t-<kind>: the same with a record of what the service and the app sent; never counted.
  o.trace = /^tu?-/.test(spec)
  let before
  L.sh(process.execPath, [join(L.HERE, 'sessions.mjs'), join(o.ud, 'home'), '7', '1'])
  try {
    await step(
      `${first} set up`,
      async () => {
        n.install1 = L.install(first)
        await o.open()
        need(o.version === first, `version ${o.version}`)
        await sleep(3000)
        await clear(o)
        for (const k of ['a', 'b', 'p', 'f', 'h']) {
          T[k] = await make(o, k)
        }
        await send(o, T.a, `clear; ${cmd(node, gen, 'fixed', o.x)}`)
        return {
          ready: o.readyMs,
          wt: o.wt,
          terminals: (await terms(o)).map((t) => j(t, 260)).slice(0, 1)
        }
      },
      true
    )
    await step('a chat answers', async () => {
      const l = await o.rpc(
        'agent.launch',
        {
          agent: 'claude',
          target: { kind: 'existing', worktree: `id:${o.wt}` },
          surface: 'chat',
          prompt: { text: `hello from round ${id}`, delivery: 'submit' }
        },
        90000
      )
      C.launch = j(l, 900)
      const a = await until(
        'the chat is listed',
        async () => {
          const x = await o.rpc('agent.list', {})
          const all = x.agents ?? x.items ?? x.conversations ?? []
          C.raw = j(x, 600)
          return all.find((y) => /chat|structured/.test(j(y))) ?? all[0]
        },
        60000,
        700
      )
      C.id = a.orcaSessionId
      await until(
        'its first answer',
        async () => (await chatText(o, C.id)).includes('Stub reply.'),
        90000,
        700
      ).catch(async (e) => {
        throw new Error(
          `${e.message} ${C.launch} ${C.raw} ${(await chatText(o, C.id).catch(String)).slice(0, 500)}`
        )
      })
      C.replies = 1
      await say1(o, C, 'second message')
      return { id: C.id }
    })
    await step('messages between terminals', async () => {
      const [a, b] = [await handle(o, T.a), await handle(o, T.b)]
      await o.rpc('orchestration.send', {
        to: b,
        from: a,
        subject: `mail ${id}`,
        body: 'before the switch'
      })
      const c = j(await o.rpc('orchestration.check', { terminal: b, all: true }), 1e5)
      need(c.includes(`mail ${id}`), c.slice(0, 500))
    })
    before = await step('session list and search', async () => {
      const v = await vault(o)
      need(
        v.list.length > 50 && v.search.daemon.length > 5,
        j([v.list.length, Object.entries(v.search).map(([k, x]) => [k, x.length]), v.status])
      )
      n.before = { sessions: v.list.length, hits: Object.values(v.search).map((x) => x.length) }
      fs.writeFileSync(join(OUT, `${id}-vault-1.json`), j(v, 1e7))
      return n.before.sessions && v
    })
    await step(
      'heavy and steady output are running',
      async () => {
        await send(o, T.p, cmd(node, gen, 'paced', o.x))
        if (!LIGHT) {
          await send(o, T.f, cmd(node, gen, 'flood', o.x))
        }
        await until(
          'both write',
          () => count(join(o.x, 'paced.at')) > 60 && (LIGHT || count(join(o.x, 'flood.at')) > 1000),
          30000
        )
        await pick(o, T.f.tabId)
        await sleep(4000)
        await send(o, T.h, cmd(node, gen, 'heavy', o.x))
        await pick(o, T.h.tabId)
        await sleep(4000)
      },
      true
    )
    n.daemons1 = o.daemons()
    n.atQuit = { paced: count(join(o.x, 'paced.at')), flood: count(join(o.x, 'flood.at')) }
    const scrollUp = async (name) => {
      const at = o.page.locator(`.terminal-pane-root[data-terminal-tab-id="${T.h.tabId}"] .xterm`)
      await at.first().hover()
      await o.page.mouse.wheel(0, -900)
      await sleep(150)
      n[name] = (await at.first().locator('.xterm-rows').innerText()).split('\n')[0].trim()
    }
    const reopen = async (v, swap) => {
      if (swap && up) {
        await scrollUp('topBefore')
      }
      const q = await o.quit(),
        at = count(join(o.x, 'paced.at'))
      need(!q.forced, `the app did not quit ${j(q)}`)
      const i = swap ? L.install(v) : null
      if (quick && process.platform === 'linux') {
        L.sh('sudo', ['rsync', '-a', '--delete', '--ignore-times', `/pkg/${v}/`, '/opt/Orca/'])
        L.sh('sudo', ['sh', '-c', 'sync; echo 3 > /proc/sys/vm/drop_caches'])
      } else if (quick && +round < 800) {
        L.sh('sudo', ['/usr/sbin/purge'])
      }
      await sleep(1500)
      const steady = count(join(o.x, 'paced.at')) - at
      const heavyAtOpen = swap ? count(join(o.x, 'heavy.at')) : 0
      await o.open()
      need(o.version === v, `version ${o.version}`)
      if (swap) {
        // The fast terminal is on screen; it stops soon after it is drawn, so its last 5,000 rows hold the moment of the switch.
        await until(
          'the fast terminal is drawn',
          async () =>
            /H\d+#/.test(
              await o.page
                .locator(`.terminal-pane-root[data-terminal-tab-id="${T.h.tabId}"] .xterm-rows`)
                .first()
                .innerText({ timeout: 2000 })
            ),
          30000,
          50
        ).catch((e) => (n.heavyNotDrawn = e.message))
        n.heavyDrawn = count(join(o.x, 'heavy.at'))
        if (up) {
          await scrollUp('topAfter')
        }
        await sleep(700)
        if (up) {
          await scrollUp('topAtStop')
        }
        fs.writeFileSync(join(o.x, 'heavy.stop'), '')
        n.atQuit.heavy = heavyAtOpen
      }
      await sleep(8000)
      await clear(o)
      return { q, i, steadyWhileClosed: steady, ready: o.readyMs, daemons: o.daemons() }
    }
    await step(
      `closed, ${second} put in place, opened`,
      async () => (n.switch = await reopen(second, true)),
      true
    )
    const shells = async () => {
      for (const k of ['a', 'b']) {
        need(alive(T[k].pid), `shell ${k} ${T[k].pid} is gone`)
        const p = await askPid(o, T[k])
        need(p === T[k].pid, `shell ${k} was ${T[k].pid}, answers ${p}`)
      }
    }
    await step('the same shells answer', shells)
    await step('no line lost or repeated', async () => {
      await sleep(4000)
      n.lines = {}
      for (const [k, name, tag] of [
        ['h', 'heavy', 'H'],
        ['p', 'paced', 'P'],
        ['f', 'flood', 'F']
      ].slice(0, quick ? 1 : LIGHT ? 2 : 3)) {
        need(name === 'heavy' || alive(+text(join(o.x, `${name}.pid`))), `${name} was ended`)
        fs.writeFileSync(join(o.x, `${name}.stop`), '')
        const last = await until(
          `${name} ends`,
          () => text(join(o.x, `${name}.last`)) && JSON.parse(text(join(o.x, `${name}.last`))),
          60000
        )
        await sleep(3000)
        const d = await contents(o, T[k].tabId)
        fs.writeFileSync(join(OUT, `${id}-${name}.txt`), d.lines.map((l) => l[0]).join('\n'))
        const w = lines(
          d.lines.map((l) => l[0]),
          tag
        )
        n.lines[name] = {
          ...w,
          written: last.n,
          atQuit: n.atQuit[name],
          coversSwitch: w.first <= (name === 'heavy' ? n.heavyDrawn : n.atQuit[name])
        }
      }
      const bad = Object.values(n.lines).some(
        (w) => w.missing || w.repeated || w.backward || w.last !== w.written || w.end !== w.written
      )
      need(!bad && (quick || n.lines.paced.coversSwitch) && n.lines.heavy.coversSwitch, j(n.lines))
      return n.lines
    })
    if (quick) {
      if (o.trace) {
        const t = await readTrace(o.app)
        fs.writeFileSync(join(OUT, `${id}-trace.json`), JSON.stringify(t))
        say('TRACE', id, t?.length ?? 'none')
      }
      return
    }
    await step('the old contents are there', async () => {
      const d = await contents(o, T.a.tabId),
        f = d.lines
          .map((l) => /^fixed (\d+) 日本 café$/.exec(l[0])?.[1])
          .filter(Boolean)
          .map(Number)
      n.fixed = f.length
      need(
        f.length === 300 && f.every((v, i) => v === i + 1),
        `${f.length} of 300, ${j(d.lines.slice(-5).map((l) => l[0]))}`
      )
    })
    const data = async (w) => {
      await step(`${w}: chat history and a new answer`, async () => {
        const s = await until(
          'history',
          async () => {
            const x = await chatText(o, C.id)
            return x.includes('second message') && x
          },
          60000,
          700
        )
        need(
          s.includes(`hello from round ${id}`) && s.split('Stub reply.').length - 1 === C.replies,
          `replies ${s.split('Stub reply.').length - 1} of ${C.replies}`
        )
        await say1(o, C, `message ${w}`)
      })
      await step(`${w}: old message kept, new one arrives`, async () => {
        const [a, b] = [await handle(o, T.a), await handle(o, T.b)]
        const c = j(await o.rpc('orchestration.check', { terminal: b, all: true }), 1e6)
        need(c.includes(`mail ${id}`), `old mail is gone: ${c.slice(0, 400)}`)
        await o.rpc('orchestration.send', { to: b, from: a, subject: `mail2 ${w} ${id}` })
        need(
          j(await o.rpc('orchestration.check', { terminal: b, all: true }), 1e6).includes(
            `mail2 ${w} ${id}`
          ),
          'new mail did not arrive'
        )
      })
      await step(`${w}: same session list and search`, async () => {
        const v = await vault(o)
        fs.writeFileSync(join(OUT, `${id}-vault-${w}.json`), j(v, 1e7))
        need(before, 'nothing to compare')
        const a = before.list.map((x) => j(x)),
          b = v.list.map((x) => j(x))
        const gone = a.filter((x) => !b.includes(x)),
          extra = b.filter((x) => !a.includes(x))
        const s = Object.keys(before.search).filter(
          (q) =>
            j(before.search[q].map((h) => j(h.slice(0, 3))).sort(), 1e6) !==
            j(v.search[q].map((h) => j(h.slice(0, 3))).sort(), 1e6)
        )
        need(
          !gone.length && !extra.length && !s.length && v.chats >= before.chats,
          j({
            gone: gone.slice(0, 2),
            extra: extra.slice(0, 2),
            goneCount: gone.length,
            extraCount: extra.length,
            search: s,
            chats: [before.chats, v.chats]
          })
        )
        return { sessions: b.length, chats: v.chats }
      })
    }
    await data('after')
    await step('a new terminal', async () => {
      T.n = await make(o, 'n')
      return { pid: T.n.pid }
    })
    n.speed = await step('time of a burst', () => speed(o, T.n))
    if (kind !== 'control') {
      await step('quit and open again', async () => {
        n.again = await reopen(second, false)
        await shells()
        need((await askPid(o, T.n)) === T.n.pid, 'the new terminal has another shell')
        const d = await contents(o, T.a.tabId)
        need(d.lines.filter((l) => /^fixed \d+ /.test(l[0])).length === 300, 'contents')
        return n.again
      })
    }
    if (kind !== 'control') {
      await data('again')
    }
    n.errors = dbErrors(o)
    if (n.errors.length) {
      say('log lines', j(n.errors, 3000))
    }
    await step('the app quits', async () => {
      const q = await o.quit()
      need(!q.forced, j(q))
      return q
    })
  } catch (e) {
    r.stopped = String(e.message ?? e).slice(0, 400)
    n.errors ??= dbErrors(o)
  } finally {
    try {
      fs.writeFileSync(join(OUT, `${id}-app.log`), o.log.slice(-3e6))
    } catch {}
    try {
      o.destroy()
    } catch (e) {
      say('destroy', e.message)
    }
    fs.writeFileSync(join(OUT, `${id}.json`), JSON.stringify(r, null, 1))
    await sleep(2000)
  }
  say('SESSION', id, r.steps.filter((s) => s.ok).length, 'of', r.steps.length, r.stopped ?? '')
}
/** Only the moment of reattaching, many times: seam:<daemon version>:<app version>:<times>. */
async function seam(spec) {
  // load: another terminal prints without pause. swap: the app's version changes every time.
  const [, d, a, times, how] = spec.split(':')
  const id = `${round}-seam-${d}-${a}-${how}`,
    V = { old: OLD, new: NEW },
    r = { id, how, daemon: d, app: a, os: `${process.platform}-${process.arch}`, cycles: [] },
    o = new Orca(L.newProfile(id))
  try {
    L.install(V[d])
    await o.open()
    await sleep(3000)
    await clear(o)
    const T = await make(o, 's')
    const stop = join(o.x, 'seam.stop'),
      last = join(o.x, 'seam.last')
    if (/^(chat|cold)/.test(how)) {
      // A chat keeps the terminal service from being handed over, so the pairing stays crossed.
      await o.rpc(
        'agent.launch',
        {
          agent: 'claude',
          target: { kind: 'existing', worktree: `id:${o.wt}` },
          surface: 'chat',
          prompt: { text: 'hello', delivery: 'submit' }
        },
        90000
      )
      await sleep(5000)
    }
    if (how !== 'swap') {
      if (how.startsWith('cold')) {
        for (const k of ['a', 'b', 'p']) {
          const X = await make(o, k)
          if (k === 'p') {
            await send(o, X, cmd(node, gen, 'paced', o.x))
          }
        }
      }
      const F = await make(o, 'f')
      await send(o, F, cmd(node, gen, 'flood', o.x))
      await pick(o, T.tabId)
    }
    await send(o, T, 'clear')
    await sleep(1000)
    for (let i = 0; i <= +times; i++) {
      // The first pass only brings in the other app.
      const base = i * 1e6
      fs.rmSync(stop, { force: true })
      fs.rmSync(last, { force: true })
      await send(o, T, cmd(node, gen, 'seam', o.x, base, how.endsWith('50') ? '50' : '10'))
      await sleep(2500)
      const q = await o.quit()
      if (!i || how === 'swap') {
        L.install(i % 2 ? V[d] : V[a])
      }
      if (how.startsWith('cold')) {
        // As after an update: the same version is written anew too, and nothing of it is in memory.
        L.sh('sudo', ['rsync', '-a', '--delete', '--ignore-times', `/pkg/${V[a]}/`, '/opt/Orca/'])
        L.sh('sudo', ['sh', '-c', 'sync; echo 3 > /proc/sys/vm/drop_caches'])
      }
      const atOpen = count(join(o.x, 'seam.at'))
      await o.open()
      await until(
        'the terminal is drawn',
        async () =>
          /S\d+#/.test(
            await o.page
              .locator(`.terminal-pane-root[data-terminal-tab-id="${T.tabId}"] .xterm-rows`)
              .first()
              .innerText({ timeout: 2000 })
          ),
        30000,
        30
      )
      const drawn = count(join(o.x, 'seam.at'))
      await sleep(500)
      fs.writeFileSync(stop, '')
      const { n } = await until('it ends', () => text(last) && JSON.parse(text(last)), 30000)
      await sleep(2500)
      const now = (await contents(o, T.tabId)).lines
        .map((l) => l[0])
        .filter((l) => +(/^S(?:-END-)?(\d+)#/.exec(l)?.[1] ?? 0) > base)
      const w = lines(now, 'S')
      const num = now.map((l) => +(/^S(\d+)#/.exec(l)?.[1] ?? 0)).filter(Boolean)
      const breaks = num
        .map((v, k) => (k && v !== num[k - 1] + 1 ? [num[k - 1] - base, v - base] : 0))
        .filter(Boolean)
      const c = {
        i,
        ...w,
        first: w.first - base,
        last: w.last - base,
        written: n - base,
        atOpen: atOpen - base,
        drawn: drawn - base,
        breaks,
        app: o.version,
        daemon: o.daemons().map((x) => `${x.kind} ${x.app} ${x.pid}`)[0],
        forced: q.forced,
        shell: alive(T.pid) && (await askPid(o, T)) === T.pid
      }
      r.cycles.push(c)
      say(id, j(c))
      fs.writeFileSync(join(OUT, `${id}.json`), JSON.stringify(r, null, 1))
    }
  } catch (e) {
    r.stopped = String(e.stack ?? e).slice(0, 600)
    say('STOPPED', id, r.stopped)
    await o.shot(id)
  }
  try {
    await o.quit()
  } catch {}
  o.destroy()
  fs.writeFileSync(join(OUT, `${id}.json`), JSON.stringify(r, null, 1))
  const c = r.cycles.slice(1)
  say(
    `SEAM ${how} daemon ${d}, app ${a}: ${c.length} reattachments, ${c.filter((x) => x.repeated).length} repeat lines, ${c.filter((x) => x.missing).length} miss lines, ${c.filter((x) => x.last !== x.written).length} lack the end; ${c.filter((x) => x.first <= x.drawn).length} hold the moment`
  )
}
for (const k of kinds) {
  await (k.startsWith('seam') ? seam(k) : session(k))
}
process.exit(0)
