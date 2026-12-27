import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { createConnection } from 'node:net'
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
  if (process.argv[2] === 'many') {
    mkdirSync(`${H}/proj`, { recursive: true })
    await rpc('repo.add', { path: `${H}/proj`, kind: 'folder' }).catch(() => {})
    const wt = (await rpc('worktree.list', {})).worktrees[0].id
    const pids = []
    for (let i = 0; i < 3; i++) {
      const t = (await rpc('terminal.create', { worktree: `id:${wt}` })).terminal.handle
      await rpc('terminal.send', {
        terminal: t,
        text: 'export KEEP=alive$((40+2)); echo PID_$$',
        enter: true
      })
      pids.push(await until(async () => /PID_(\d+)/.exec(await tail(t))?.[1]))
      if (i === 2) {
        const loop =
          'n=0; while :; do n=$((n+1)); echo "$n $(date +%s%N) $$" >> ~/count.txt; echo "tick $n"; sleep 0.1; done'
        await rpc('terminal.send', { terminal: t, text: loop, enter: true })
      }
    }
    writeFileSync(`${H}/terms.json`, JSON.stringify(pids))
    console.log('3 TERMINALS', pids.join(' '))
  } else if (process.argv[2] === 'checkmany') {
    const pids = JSON.parse(readFileSync(`${H}/terms.json`))
    const n = Math.floor(Math.random() * 1e6)
    const ts = (await rpc('terminal.list', {})).terminals
    const found = new Set()
    for (const t of ts) {
      await rpc('terminal.send', {
        terminal: t.handle,
        text: `echo K${n}_$KEEP P_$$`,
        enter: true
      }).catch(() => {})
    }
    await until(async () => {
      for (const t of ts) {
        const m = new RegExp(`K${n}_alive42 P_(\\d+)`).exec(await tail(t.handle))
        if (m) {
          found.add(m[1])
        }
      }
      return pids.slice(0, 2).every((x) => found.has(x))
    })
    // The third shell is busy counting: its numbers must go on without a hole, and still reach the server.
    const rows = () =>
      readFileSync(`${H}/count.txt`, 'utf8')
        .trim()
        .split('\n')
        .map((l) => l.split(' ').map(Number))
    const before = rows().length
    await sleep(2000)
    const all = rows()
    const whole = all.every((r, i) => r[0] === i + 1 && String(r[2]) === pids[2])
    const gap = Math.round(Math.max(...all.slice(1).map((r, i) => r[1] - all[i][1])) / 1e6)
    const seen = await until(async () => {
      for (const t of ts) {
        const m = /.*tick (\d+)/s.exec(await tail(t.handle))
        if (m && Number(m[1]) >= before) {
          return m[1]
        }
      }
    })
    if (ts.length !== 3 || !whole || all.length <= before) {
      throw new Error(`terminals ${ts.length}, whole ${whole}, ${before} then ${all.length}`)
    }
    console.log(
      `ALL 3 KEPT ${pids.join(' ')}, counted to ${all.length} without a hole, longest pause ${gap} ms, screen shows ${seen}`
    )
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
