// LAB ONLY: runs as the SSH user on the host. remote.cjs <command> [base64 json]
import { readFileSync, writeFileSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { createConnection } from 'node:net'
import { randomUUID } from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
import { homedir, userInfo } from 'node:os'
import { join } from 'node:path'
import { parsePairingCode } from '@@/shared/remote-runtime/pairing/pairing'
import { pairedRuntimeConnectionFromOffer } from '@@/shared/remote-runtime/pairing/paired-runtime-connection'
import { subscribeRemoteRuntimeTransport } from '@@/shared/remote-runtime/requests/remote-runtime-subscription-transport'
import { structuredAgentSessionCreateParams } from '@@/shared/agent-session/lifecycle/operations/structured-agent-session-create'
type J = ReturnType<typeof JSON.parse>
const H = homedir(),
  ud = join(H, '.orca'),
  proj = join(H, 'proj')
const meta = () => JSON.parse(readFileSync(join(ud, 'orca-runtime.json'), 'utf8'))
const call = (method: string, params: J, onLine: (x: J) => boolean, ms: number) =>
  new Promise<void>((ok, no) => {
    const m = meta()
    const s = createConnection(m.transports.find((t: J) => t.kind === 'named-pipe').endpoint)
    let b = ''
    const t = setTimeout(() => {
      s.destroy()
      no(new Error(`timeout ${method}`))
    }, ms)
    const end = (e?: Error) => {
      clearTimeout(t)
      s.destroy()
      e ? no(e) : ok()
    }
    s.on('connect', () =>
      s.write(`${JSON.stringify({ id: randomUUID(), authToken: m.authToken, method, params })}\n`)
    )
    s.on('error', end)
    s.on('data', (d) => {
      b += d
      const l = b.split('\n')
      b = l.pop()!
      for (const x of l.map((y) => JSON.parse(y))) {
        if (!x._keepalive && onLine(x)) {
          return end()
        }
      }
    })
  })
const rpc = async (method: string, params: J = null, ms = 30000): Promise<J> => {
  let r: J
  await call(method, params, (x) => ((r = x), true), ms)
  if (!r.ok) {
    throw new Error(`${method} ${JSON.stringify(r.error)}`)
  }
  return r.result
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const until = async <T>(n: string, f: () => Promise<T>, ms = 40000): Promise<T> => {
  const e = Date.now() + ms
  let last: J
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
  throw new Error(`timeout: ${n} ${last?.message ?? ''}`)
}
const tail = async (t: string) =>
  JSON.stringify((await rpc('terminal.read', { terminal: t })).terminal.tail)
const send = (t: string, text: string, enter = true) =>
  rpc('terminal.send', { terminal: t, text, enter })
const state = () => JSON.parse(readFileSync(join(H, 'term.json'), 'utf8'))
const wt = async () => (await rpc('worktree.list', {})).worktrees[0].id
const live = async () =>
  until('terminal listed', async () =>
    (await rpc('terminal.list', {})).terminals.find((t: J) => t.connected !== false)
  )
const cmds: Record<string, (a: J) => Promise<J>> = {
  status: async () => ({
    user: userInfo().username,
    meta: { pid: meta().pid, transports: meta().transports.map((t: J) => t.kind) },
    status: await rpc('status.get')
  }),
  rpc: async (a) => rpc(a.method, a.params, a.ms),
  create: async (a) => {
    mkdirSync(proj, { recursive: true })
    await rpc('repo.add', { path: proj, kind: 'folder' })
    const t = (await rpc('terminal.create', { worktree: `id:${await wt()}` })).terminal.handle
    await until('prompt', async () => /PS |>/.test(await tail(t)), 60000)
    await send(t, `$env:KEEP="alive$(40+2)"; echo "PID_$PID"`)
    const pid = await until('shell', async () => /PID_(\d+)/.exec(await tail(t))?.[1])
    writeFileSync(join(H, `${a.name ?? 'term'}.json`), JSON.stringify({ pid }))
    return { shell: Number(pid) }
  },
  // Asks every terminal, so an older daemon's own terminal is found by its shell.
  check: async (a) => {
    const { pid } = JSON.parse(readFileSync(join(H, `${a.name ?? 'term'}.json`), 'utf8')),
      n = Math.floor(Math.random() * 1e6)
    const found = await until('same shell', async () => {
      for (const t of (await rpc('terminal.list', {})).terminals) {
        await send(t.handle, `echo "K${n}_$($env:KEEP)_P_$PID"`).catch(() => {})
      }
      await sleep(700)
      for (const t of (await rpc('terminal.list', {})).terminals) {
        if ((await tail(t.handle).catch(() => '')).includes(`K${n}_alive42_P_${pid}`)) {
          return t.handle
        }
      }
    })
    if (a.close) {
      await rpc('terminal.close', { terminal: found })
    }
    return { sameShell: Number(pid), projects: (await rpc('worktree.list', {})).worktrees.length }
  },
  pidFiles: async (a) => {
    const files = readdirSync(ud, { recursive: true })
      .map(String)
      .filter((f) => /daemon-v\d+\.pid$/.test(f))
    if (a.damage) {
      for (const f of files) {
        writeFileSync(join(ud, f), '{damaged')
      }
    }
    return files.map((f) => [f, readFileSync(join(ud, f), 'utf8').slice(0, 400)])
  },
  ctrlc: async () => {
    const { pid } = state(),
      t = (await live()).handle,
      n = Math.floor(Math.random() * 1e6)
    await send(t, 'ping -t 127.0.0.1')
    await until('ping running', async () => /TTL=|time/.test(await tail(t)))
    await sleep(1500)
    await send(t, '\x03', false)
    await sleep(500)
    await send(t, `echo "C${n}_$(50+5)_$PID"`)
    await until('prompt back', async () => (await tail(t)).includes(`C${n}_55_${pid}`))
    return { interrupted: true }
  },
  unicode: async () => {
    const t = (await live()).handle
    await send(
      t,
      `[Console]::OutputEncoding=[Text.Encoding]::UTF8; echo ("U" + [char]0x65E5 + [char]0x672C + [char]0xE9 + (6*7))`
    )
    await until('unicode', async () => (await tail(t)).includes('U\u65e5\u672c\u00e942'))
    return { ok: true }
  },
  burst: async () => {
    const t = (await live()).handle
    const t0 = Date.now()
    await send(t, `1..20000 | % { "line $_ " + ("x"*80) }; echo "B_$(100+11)"`)
    await until('burst', async () => (await tail(t)).includes('B_111'), 120000)
    return { ms: Date.now() - t0 }
  },
  watch: async () => {
    const root = join(H, '.orca-remote'),
      slot = JSON.parse(readFileSync(join(root, 'orcad-active.json'), 'utf8')).active
    const ready = readFileSync(join(root, `orcad-${slot}`, '.orcad-readiness'), 'utf8')
    const offer = [...ready.matchAll(/"((?:orca|https?):[^"]+)"/g)]
      .map((m) => parsePairingCode(m[1]!))
      .find(Boolean)
    if (!offer) {
      throw new Error('no pairing in the readiness file')
    }
    const conn = pairedRuntimeConnectionFromOffer({
      ...offer,
      endpoint: `ws://127.0.0.1:${new URL(offer.endpoint).port}`
    } as never)
    const seen: J[] = [],
      name = `w${Date.now()}.txt`,
      w = `id:${await wt()}`
    let err = ''
    const sub = await subscribeRemoteRuntimeTransport(conn, 'files.watch', { worktree: w }, 20000, {
      onResponse: (r) => seen.push(r),
      onError: (e) => (err = e.message)
    })
    const changed = () =>
      seen.filter((x) => x.result?.type === 'changed').flatMap((x) => x.result.events)
    await until('ready', async () => seen.some((x) => x.result?.type === 'ready'), 20000)
    await sleep(3000)
    const before = changed().length
    const t = Date.now()
    writeFileSync(join(proj, name), 'x')
    // Windows answers with one whole-folder refresh ("overflow"), not the file's name.
    const event = await until('watch event', async () => changed()[before], 25000).catch((e) => {
      throw new Error(`${e.message} ${err} saw ${JSON.stringify(seen).slice(0, 900)}`)
    })
    const ms = Date.now() - t
    const listed = JSON.stringify(await rpc('files.readDir', { worktree: w, relativePath: '' }))
    sub.close()
    if (before !== 0) {
      throw new Error(`events before the write: ${before}`)
    }
    if (!listed.includes(name)) {
      throw new Error(`refresh does not list the file: ${listed.slice(0, 300)}`)
    }
    return { event, ms, listedAfterRefresh: true }
  },
  search: async () => {
    writeFileSync(join(proj, 'find.txt'), 'needle_7431\n')
    const r = await rpc('files.search', { worktree: `id:${await wt()}`, query: 'needle_7431' })
    if (!JSON.stringify(r).includes('find.txt')) {
      throw new Error(JSON.stringify(r).slice(0, 300))
    }
    return { found: true }
  },
  chat: async () => {
    writeFileSync(join(H, 'turn-seconds'), '6')
    const made = await rpc(
      'agentSession.create',
      structuredAgentSessionCreateParams({
        sessionId: randomUUID(),
        worktree: `id:${await wt()}`,
        agent: 'kiro' as never,
        randomUuid: randomUUID,
        firstMessage: {
          clientMessageId: randomUUID(),
          body: {
            kind: 'message',
            role: 'user',
            blocks: [{ type: 'text', text: 'count' }]
          } as never
        }
      } as never)
    )
    const log = await until(
      'turn complete',
      async () => {
        const l = readFileSync(join(H, 'kiro.log'), 'utf8')
        return l.includes('TURN complete') && l
      },
      60000
    ).catch((e) => {
      throw new Error(`${e.message} ${JSON.stringify(made).slice(0, 400)}`)
    })
    return { log: log.trim().split('\n').slice(-2) }
  },
  browser: async () => {
    const orca = join(ud, 'cli', 'bin', 'orca.exe')
    const run = (...a: string[]) => {
      const r = spawnSync(orca, [...a, '--worktree', `path:${proj}`, '--json'], {
        encoding: 'utf8',
        timeout: 120000,
        cwd: proj,
        windowsHide: true,
        env: { ...process.env, ORCA_USER_DATA_PATH: ud }
      })
      return `${r.status} ${(r.stdout + r.stderr).trim()}`
    }
    let made = ''
    for (let i = 0; i < 6; i++) {
      made = run('browser', 'tab', 'create', '--url', 'about:blank')
      if (made.startsWith('0 ')) {
        break
      }
      await sleep(3000)
    }
    const answer = run('browser', 'eval', '--expression', "'lab' + 6 * 7")
    if (!answer.includes('lab42')) {
      throw new Error(`create: ${made.slice(0, 600)} || eval: ${answer.slice(0, 600)}`)
    }
    return { evaluated: 'lab42' }
  },
  // Separate data root, one server at a time, alternating; the order flips each round.
  startup: async (a) => {
    const root = join(H, '.orca-remote'),
      rt = readdirSync(join(root, 'runtimes')).find((d) => /^node-[a-f0-9]{64}$/.test(d))!,
      node = join(root, 'runtimes', rt, 'node.exe'),
      nslot = join(root, `orcad-${a.node}`)
    const arms: Record<string, string[]> = {
      'node, compile cache empty': [node, join(nslot, 'orcad.js')],
      'node, compile cache warm': [node, join(nslot, 'orcad.js')],
      bun: [join(root, `orcad-${a.bun}`, 'orcad.exe')]
    }
    const out: Record<string, J> = {}
    for (let i = 0; i <= a.n; i++) {
      const names = Object.keys(arms)
      for (const k of i % 2 ? names.toReversed() : names) {
        const u = join(H, 'bench', `${i}-${names.indexOf(k)}`),
          cache = join(u, 'cc')
        mkdirSync(u, { recursive: true })
        const warm = join(nslot, '.orcad-compile-cache')
        const [exe, ...args] = arms[k]!
        const boot = () =>
          new Promise<number>((ok, no) => {
            const t0 = performance.now()
            const c = spawn(exe!, [...args, '--json', '--port', '0'], {
              windowsHide: true,
              stdio: ['ignore', 'pipe', 'pipe'],
              env: {
                ...process.env,
                ORCA_USER_DATA: u,
                ORCA_USER_DATA_PATH: u,
                NODE_COMPILE_CACHE: k.endsWith('warm') ? warm : cache
              }
            })
            let o = '',
              e = ''
            const t = setTimeout(() => {
              c.kill()
              no(new Error(`${k} never ready ${e.slice(-600)}`))
            }, 90000)
            c.stderr.on('data', (d) => (e += d))
            c.stdout.on('data', (d) => {
              o += d
              if (o.includes('orca_server_ready')) {
                clearTimeout(t)
                const ms = Math.round(performance.now() - t0)
                spawnSync('taskkill', ['/T', '/F', '/PID', String(c.pid)], { windowsHide: true })
                setTimeout(() => ok(ms), 700)
              }
            })
            c.on(
              'exit',
              (x) =>
                !o.includes('orca_server_ready') && no(new Error(`${k} exit ${x} ${e.slice(-600)}`))
            )
          })
        const ms = await boot()
        out[k] ??= { ms: [], cacheFiles: 0 }
        if (i > 0) {
          out[k].ms.push(ms)
        }
        try {
          out[k].cacheFiles = readdirSync(k.endsWith('warm') ? warm : cache, {
            recursive: true
          }).length
        } catch {}
        try {
          rmSync(u, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
        } catch {}
      }
    }
    for (const v of Object.values(out)) {
      const s = v.ms.toSorted((x: number, y: number) => x - y)
      v.median = (s[Math.floor((s.length - 1) / 2)] + s[Math.floor(s.length / 2)]) / 2
      v.min = s[0]
      v.max = s.at(-1)
    }
    return out
  },
  ls: async (a) => readdirSync(join(H, a.dir))
}
const [, , name = '', arg] = process.argv
cmds[name]!(arg ? JSON.parse(Buffer.from(arg, 'base64').toString()) : {}).then(
  (r) => {
    console.log(`LAB ${Buffer.from(JSON.stringify({ ok: true, r })).toString('base64')}`)
    process.exit(0)
  },
  (e) => {
    console.log(
      `LAB ${Buffer.from(JSON.stringify({ ok: false, e: String(e.message).slice(0, 2000) })).toString('base64')}`
    )
    process.exit(0)
  }
)
