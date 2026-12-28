import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { createConnection } from 'node:net'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
const H = process.env.HOME,
  ud = `${H}/.orca`
const rpc = (method, params = null) =>
  new Promise((ok, no) => {
    const m = JSON.parse(readFileSync(`${ud}/orca-runtime.json`))
    const s = createConnection(m.transports.find((t) => t.kind === 'unix').endpoint)
    let b = ''
    const t = setTimeout(() => {
      s.destroy()
      no(new Error(`timeout ${method}`))
    }, 20000)
    s.on('connect', () =>
      s.write(`${JSON.stringify({ id: randomUUID(), authToken: m.authToken, method, params })}\n`)
    )
    s.on('error', (e) => {
      clearTimeout(t)
      no(e)
    })
    s.on('data', (d) => {
      b += d
      for (const l of b.split('\n').slice(0, -1)) {
        const x = JSON.parse(l)
        if (!x._keepalive) {
          clearTimeout(t)
          s.destroy()
          return x.ok ? ok(x.result) : no(new Error(JSON.stringify(x.error)))
        }
      }
      b = b.slice(b.lastIndexOf('\n') + 1)
    })
  })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const until = async (f, ms = 20000) => {
  const e = Date.now() + ms
  let last
  while (Date.now() < e) {
    try {
      const v = await f()
      if (v) {
        return v
      }
    } catch (x) {
      last = x
    }
    await sleep(200)
  }
  throw new Error(`timeout ${last?.message}`)
}
const tail = async (t) =>
  JSON.stringify((await rpc('terminal.read', { terminal: t })).terminal.tail)
try {
  if (process.argv[2] === 'running') {
    const { pid } = JSON.parse(readFileSync(`${ud}/orca-runtime.json`))
    const args = execFileSync('/bin/ps', ['-ww', '-o', 'args=', '-p', String(pid)], {
      encoding: 'utf8'
    })
    const runtime = /\/orcad --json/.test(args) ? 'bun' : /bin\/node /.test(args) ? 'node' : '?'
    console.log(runtime, (await until(() => rpc('status.get'))).appVersion)
  } else if (process.argv[2] === 'create') {
    mkdirSync(`${H}/proj`, { recursive: true })
    await rpc('repo.add', { path: `${H}/proj`, kind: 'folder' }).catch(() => {})
    const wt = (await rpc('worktree.list', {})).worktrees[0].id
    const t = (await rpc('terminal.create', { worktree: `id:${wt}` })).terminal.handle
    await rpc('terminal.send', {
      terminal: t,
      text: 'export KEEP=alive$((40+2)); echo PID_$$',
      enter: true
    })
    const pid = await until(async () => /PID_(\d+)/.exec(await tail(t))?.[1])
    writeFileSync(`${H}/term.json`, JSON.stringify({ pid }))
    console.log('terminal created, shell', pid)
  } else {
    const { pid } = JSON.parse(readFileSync(`${H}/term.json`))
    const n = Math.floor(Math.random() * 1e6)
    const ts = (await rpc('terminal.list', {})).terminals
    for (const t of ts) {
      await rpc('terminal.send', {
        terminal: t.handle,
        text: `echo K${n}_$KEEP P_$$`,
        enter: true
      }).catch(() => {})
    }
    const ok = await until(async () => {
      for (const t of ts) {
        if ((await tail(t.handle)).includes(`K${n}_alive42 P_${pid}`)) {
          return true
        }
      }
    })
    console.log('SAME SHELL', pid, ok, 'terminals', ts.length)
  }
} catch (e) {
  console.log('TERMINAL LOST/FAIL', e.message)
}
