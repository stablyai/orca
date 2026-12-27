// LAB ONLY, outside the frozen study. node chatmem.mjs <idle seconds> <0,1,5 | repeat>
// Four servers together (Node twice, Bun twice), with 0, 1 and 5 chats that were made before a restart.
import { execFileSync, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  appendFileSync,
  chmodSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { createRequire } from 'node:module'
import { createConnection } from 'node:net'
import { join } from 'node:path'
const W = import.meta.dirname,
  IDLE = Number(process.argv[2]),
  C = createRequire(import.meta.url)('./params.cjs'),
  L = join(W, 'slots/bun'),
  P = JSON.parse(readFileSync(join(L, 'orcad-runtime-fallback.json'))).pairs[0],
  RT = readdirSync(join(L, 'runtimes')).find((d) => d.startsWith('node-')),
  NODE = join(L, 'runtimes', RT, 'bin/node'),
  root = join(W, 'chat'),
  sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const usage = (pids) =>
  execFileSync(join(W, 'usage'), pids.map(String), { encoding: 'utf8' })
    .trim()
    .split('\n')
    .map((l) => l.split(' ').map(Number))
const childrenOf = (pid) => {
  const rows = execFileSync('/bin/ps', ['-axo', 'pid=,ppid='], { encoding: 'utf8' })
    .trim()
    .split('\n')
    .map((l) => l.trim().split(/\s+/).map(Number))
  const found = [pid]
  for (const p of found) {
    found.push(...rows.filter((q) => q[1] === p).map((q) => q[0]))
  }
  return found
}
async function start(s) {
  const cmd = s.node
    ? [
        NODE,
        '--disable-wasm-trap-handler',
        '--wasm-max-mem-pages=1024',
        '--max-semi-space-size=8',
        join(L, `orcad-${P.node}`, 'orcad.js')
      ]
    : [join(L, `orcad-${P.bun}`, 'orcad')]
  s.c = spawn(cmd[0], [...cmd.slice(1), '--json', '--port', '0'], {
    env: s.env,
    cwd: s.h,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true
  })
  let err = ''
  s.c.stderr.on('data', (d) => (s.err = err = (err + String(d)).slice(-6000)))
  const ready = await new Promise((ok, no) => {
    let o = ''
    s.c.stdout.on('data', (d) => {
      o += String(d)
      const l = o.split('\n').find((x) => x.includes('orca_server_ready') && x.endsWith('}'))
      if (l) {
        ok(JSON.parse(l))
      }
    })
    s.c.once('exit', (k) => no(new Error(`${s.v} exit ${k} ${err}`)))
    setTimeout(() => no(new Error(`${s.v} start timeout ${err}`)), 90000).unref()
  })
  s.daemon = ready.health.terminalDaemon.pid
  const m = JSON.parse(readFileSync(join(s.u, 'orca-runtime.json'))),
    ep = m.transports.find((t) => t.kind === 'unix').endpoint
  s.rpc = (method, params = null) =>
    new Promise((ok, no) => {
      const k = createConnection(ep)
      let b = ''
      k.on('error', no)
      k.on('connect', () =>
        k.write(`${JSON.stringify({ id: '1', authToken: m.authToken, method, params })}\n`)
      )
      k.on('data', (d) => {
        b += String(d)
        const l = b
          .split('\n')
          .slice(0, -1)
          .map((x) => JSON.parse(x))
          .find((x) => !x._keepalive)
        if (l) {
          k.destroy()
          if (l.ok) {
            ok(l.result)
          } else {
            no(new Error(method + JSON.stringify(l.error)))
          }
        }
      })
    })
}
const stop = async (s) => {
  const gone = new Promise((r) => s.c.once('exit', r))
  s.c.kill('SIGTERM')
  await Promise.race([gone, sleep(20000)])
}
const turns = (s) => {
  try {
    return readFileSync(join(s.h, 'kiro.log'), 'utf8').split('TURN complete 2000').length - 1
  } catch {
    return 0
  }
}
const waitTurns = async (s, n) => {
  for (let i = 0; i < 240; i++) {
    if (turns(s) >= n) {
      return
    }
    await sleep(500)
  }
  console.log('STUCK', s.v, turns(s), 'of', n, 'turns')
  console.log(readFileSync(join(s.h, 'kiro.log'), 'utf8'))
  for (const sessionId of s.ids) {
    const h = JSON.stringify(await s.rpc('agentSession.history', { sessionId, direction: 'tail' }))
    console.log('CHAT', sessionId, h.length, h.slice(0, 700), '...', h.slice(-700))
  }
  console.log('SERVER', s.err)
  console.log(
    execFileSync('/bin/ps', ['-axo', 'pid=,ppid=,etime=,pcpu=,comm='], { encoding: 'utf8' })
      .split('\n')
      .filter((l) => /node|orcad|kiro/.test(l))
      .join('\n')
  )
  throw new Error(`${s.v}: ${turns(s)} of ${n} turns`)
}
const text = (t) => ({ kind: 'message', role: 'user', blocks: [{ type: 'text', text: t }] })
const read = (chats, when, S) => {
  for (const s of S) {
    const server = childrenOf(s.c.pid),
      all = [...new Set([s.c.pid, s.daemon, ...server, ...childrenOf(s.daemon)])],
      u = usage(all),
      mb = (n) => Math.round(n / 1e6),
      sum = (i) => mb(u.reduce((t, x) => t + x[i], 0))
    const row = {
      chats,
      when,
      v: s.v,
      private: mb(u[0][0]),
      peak: mb(u[0][1]),
      resident: mb(u[0][2]),
      allPrivate: sum(0),
      allResident: sum(2),
      processes: all.length
    }
    console.log('MEM', JSON.stringify(row))
    appendFileSync(join(W, 'chatmem.jsonl'), `${JSON.stringify(row)}\n`)
  }
}
const REPEAT = process.argv[3] === 'repeat',
  tally = {}
for (const chats of REPEAT ? Array(8).fill(5) : process.argv[3].split(',').map(Number)) {
  rmSync(root, { recursive: true, force: true, maxRetries: 5 })
  const S = ['node1', 'bun1', 'node2', 'bun2'].map((v) => {
    const h = join(root, v, 'h'),
      u = join(root, v, 'u'),
      bin = join(root, v, 'bin'),
      repo = join(root, v, 'repo')
    for (const d of [h, u, bin, repo]) {
      mkdirSync(d, { recursive: true })
    }
    const agent = readFileSync(join(W, 'kiro-cli'), 'utf8').replace(/^#!.*/, `#!${NODE}`)
    writeFileSync(join(bin, 'kiro-cli'), agent)
    chmodSync(join(bin, 'kiro-cli'), 0o755)
    const PATH = `${bin}:/usr/bin:/bin`
    writeFileSync(join(h, '.bash_profile'), `export PATH='${PATH}'\n`)
    writeFileSync(join(repo, 'a.txt'), 'x\n')
    execFileSync(
      'sh',
      [
        '-c',
        'git init -qb main && git config user.email a@b && git config user.name x && git add -A && git commit -qm seed'
      ],
      { cwd: repo, env: { HOME: h, PATH } }
    )
    const env = {
      HOME: h,
      USER: 'bench',
      SHELL: '/bin/bash',
      PATH,
      LANG: 'en_US.UTF-8',
      TERM: 'xterm-256color',
      ORCA_USER_DATA: u,
      ORCA_BACKGROUND_LAUNCH: '1',
      ORCA_TELEMETRY_DISABLED: '1',
      DO_NOT_TRACK: '1',
      ORCA_ORCAD_MANAGED_ACTIVATION_ROOT: join(root, v, 'act')
    }
    return { v, h, u, repo, env, node: v.startsWith('node'), ids: [] }
  })
  for (const s of S) {
    await start(s)
    await s.rpc('settings.update', { nativeChatResumeWorkOnRestart: true })
    await s.rpc('repo.add', { path: s.repo })
    const wt = (await s.rpc('worktree.list', {})).worktrees.find((q) =>
      (q.path ?? '').includes(s.repo)
    ).id
    for (let i = 0; i < chats; i++) {
      const sessionId = randomUUID()
      const made = await s.rpc(
        'agentSession.create',
        C.structuredAgentSessionCreateParams({
          sessionId,
          worktree: `id:${wt}`,
          agent: 'kiro',
          randomUuid: randomUUID,
          firstMessage: { clientMessageId: randomUUID(), body: text('count please') }
        })
      )
      if (!made.ok) {
        throw new Error(JSON.stringify(made).slice(0, 600))
      }
      s.ids.push(sessionId)
    }
    if (REPEAT) {
      const t = Date.now(),
        ok = await waitTurns(s, chats).then(
          () => true,
          () => false
        )
      tally[s.v] = [...(tally[s.v] ?? []), ok ? Math.round((Date.now() - t) / 1000) : 'STUCK']
      console.log('TALLY', JSON.stringify(tally))
      continue
    }
    await waitTurns(s, chats)
    await sleep(3000)
    await stop(s)
    await start(s)
  }
  if (REPEAT) {
    for (const s of S) {
      await stop(s)
    }
    continue
  }
  await sleep(15000)
  read(chats, '1 restarted', S)
  for (const s of S) {
    for (const sessionId of s.ids) {
      let sent
      for (let k = 0; k < 5 && !sent?.ok; k++) {
        const h = await s.rpc('agentSession.history', { sessionId, direction: 'tail' })
        sent = await s.rpc(
          'agentSession.send',
          C.structuredAgentSessionMessageSendMutation({
            sessionId,
            clientOperationId: C.createStructuredAgentSessionOperationId(randomUUID),
            expectedRuntimeFence: (h.page ?? h).fence ?? h.fence ?? 1,
            body: text('and again')
          })
        )
        if (!sent.ok) {
          console.log(s.v, 'send again', JSON.stringify(sent).slice(0, 300))
          await sleep(2000)
        }
      }
    }
    await waitTurns(s, chats * 2)
  }
  await sleep(2000)
  read(chats, '2 all chats loaded', S)
  await sleep(IDLE * 1000)
  read(chats, '3 after idling', S)
  for (const s of S) {
    await stop(s)
  }
  try {
    execFileSync('/usr/bin/pkill', ['-9', '-f', `${root}/`])
  } catch {}
  await sleep(2000)
}
process.exit(0)
