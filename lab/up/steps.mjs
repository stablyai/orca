// LAB ONLY. What a session of run.mjs does in the app, and how it reads the result.
import * as fs from 'node:fs'
import { join } from 'node:path'
import * as L from './lib.mjs'
import { dump } from './inside.mjs'
const { sleep, j, need, until, WIN } = L
export const text = (f) => {
  try {
    return fs.readFileSync(f, 'utf8').trim()
  } catch {
    return ''
  }
}
/** Numbered lines of one kind: which are absent, repeated or out of order between the first and the last kept one. */
export const wordOf = (name) => {
  const letters = 'abcdefghijklmnopqrstuvwxyz',
    turn = +/\d+$/.exec(name)[0] % 26
  return letters.slice(turn) + letters.slice(0, turn)
}
export const lines = (all, tag, word = 'abcdefghijklmnopqrstuvwxyz') => {
  const n = all
    .map((l) => new RegExp(`^${tag}(\\d+)# ${word}$`).exec(l)?.[1])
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
  let end = last
  while (seen.has(end - 1)) {
    end--
  }
  return {
    first,
    last,
    unbroken: last - end + 1,
    kept: n.length,
    missing,
    repeated: n.length - seen.size,
    backward: n.filter((v, i) => i && v < n[i - 1]).length,
    other,
    foreign: all.filter((l) => new RegExp(`^${tag}\\d+# [a-z]{26}$`).test(l) && !l.endsWith(word))
      .length,
    end: +(all.map((l) => new RegExp(`^${tag}-END-(\\d+)#`).exec(l)?.[1]).find(Boolean) ?? 0)
  }
}
{
  // The checker must see one lost and one doubled line.
  const g = Array.from({ length: 50 }, (_, i) => `P${i + 1}# abcdefghijklmnopqrstuvwxyz`)
  need(
    lines(g, 'P').missing === 0 &&
      lines(g.toSpliced(20, 1), 'P').missing === 1 &&
      lines(g.toSpliced(20, 0, g[20]), 'P').repeated === 1 &&
      lines(g.toSpliced(20, 0, `P7# ${wordOf('t3')}`), 'P').foreign === 1,
    'line checker is blind'
  )
}
/** A count another process is rewriting; an empty read is tried again. */
export const count = (f) => {
  for (const end = Date.now() + 1500; Date.now() < end;) {
    const v = +text(f)
    if (v) {
      return v
    }
  }
  return 0
}
// The hosted Intel Mac can't start the app in time beside a terminal that prints without pause.
export const LIGHT = process.platform === 'darwin' && process.arch === 'x64'
export const node = process.execPath,
  gen = join(L.HERE, 'gen.cjs')
export const cmd = (...a) => (WIN ? '& ' : '') + a.map((x) => `"${x}"`).join(' ')
export const pick = async (o, tabId) => {
  const t = o.page.locator(`[data-testid="sortable-tab"][data-tab-id="${tabId}"]`).first()
  await t.click({ timeout: LIGHT ? 90000 : 10000 })
  await o.page
    .locator(`.terminal-pane-root[data-terminal-tab-id="${tabId}"] .xterm`)
    .first()
    .waitFor()
  await sleep(900)
}
export const clear = async (o) => {
  for (
    let i = 0;
    i < 4 && (await o.page.locator('[role=dialog]:visible, [role=alertdialog]:visible').count());
    i++
  ) {
    await o.page.keyboard.press('Escape')
    await sleep(300)
  }
}
export const contents = async (o, tabId) => {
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
export const terms = async (o) => (await o.rpc('terminal.list', {})).terminals
export const handle = async (o, T) =>
  (
    await until(
      `terminal ${T.name}`,
      async () => (await terms(o)).find((x) => x.tabId === T.tabId),
      30000
    )
  ).handle
export const send = async (o, T, t) =>
  o.rpc('terminal.send', { terminal: await handle(o, T), text: t, enter: true })
export const pidCmd = (f) => (WIN ? `$PID | Out-File -Encoding ascii "${f}"` : `echo $$ > "${f}"`)
export const askPid = async (o, T) => {
  const f = join(o.x, `${T.name}.pid`)
  fs.rmSync(f, { force: true })
  await send(o, T, pidCmd(f))
  return until(`${T.name} answers`, () => +text(f), 30000)
}
export const make = async (o, name) => {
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
export const vault = async (o) => {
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
export const chatText = async (o, id) => j(await o.rpc('agent.read', { id, limit: 50 }), 1e6)
export const say1 = async (o, C, t) => {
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
export const LINES = WIN || LIGHT ? 300000 : 1000000
/** Milliseconds until the last line of a burst is drawn, five times after one for warming up. */
export const speed = async (o, T) => {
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
export const dbErrors = (o) =>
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
