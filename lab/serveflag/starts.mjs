// LAB ONLY. node starts.mjs <node|bun> <out.jsonl> [bun package]   see RULE.md, "Starts and restarts"
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { connect } from './client.mjs'
import {
  cleanEnv,
  FLAG,
  killAll,
  LAB,
  layOut,
  MAC,
  processes,
  serverOf,
  startServe,
  startSsh,
  WINDOWS
} from './common.mjs'

const [mode, OUT, bunPackage] = process.argv.slice(2)
const work = join(LAB, 'starts')
rmSync(work, { recursive: true, force: true })
let failed = false
const check = (ok, step, detail) => {
  failed ||= !ok
  const row = { ok: Boolean(ok), step, detail }
  console.log(JSON.stringify(row))
  appendFileSync(OUT, `${JSON.stringify(row)}\n`)
}
const attempt = async (name, body) => {
  try {
    await body()
  } catch (error) {
    check(false, name, String(error.stack ?? error).slice(0, 2500))
  }
  killAll(`${work}/`)
  await sleep(1500)
}
const folder = (name) => {
  const data = join(work, name)
  mkdirSync(data, { recursive: true })
  return data
}
const waitFor = async (what, read, ms = 180_000) => {
  const until = Date.now() + ms
  let last
  while (Date.now() < until) {
    try {
      const value = read()
      if (value) {
        return value
      }
    } catch (error) {
      last = error
    }
    await sleep(500)
  }
  throw new Error(`timed out: ${what} ${last ?? ''}`)
}

/** What a program started in a terminal of this server gets, and every process that carries the flag. */
async function checkInheritance(step, ready, data, expected) {
  const link = await connect(ready, data)
  const terminal = await link.terminal()
  const file = join(data, 'inherited.json')
  terminal.run('inherited.js', file)
  const inherited = await waitFor('the report from the terminal', () =>
    existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null
  )
  check(
    inherited.execArgv.length === 0 && inherited.environment.length === 0,
    `${step}: a program in a terminal inherits nothing`,
    inherited
  )
  const carriers = processes().filter(
    (p) => p.command.includes(FLAG) && !/semi-space-size=8 --max-semi-space-size=4/.test(p.command)
  )
  check(
    JSON.stringify(carriers.map((p) => p.pid)) === JSON.stringify(expected),
    `${step}: only the server runs with ${FLAG}`,
    carriers.map((p) => `${p.pid} ${p.command.slice(0, 220)}`)
  )
  const daemon = processes().find((p) => p.pid === ready.health.terminalDaemon.pid)
  check(
    mode === 'bun' || [...daemon.command.matchAll(/semi-space-size=(\d+)/g)].at(-1)?.[1] === '4',
    `${step}: the terminal service keeps 4`,
    daemon?.command.slice(0, 300)
  )
  link.close()
}

if (mode === 'bun') {
  const slot = join(bunPackage, 'orcad')
  const build = { root: bunPackage, slot, node: join(slot, 'orcad') }
  await attempt('bun', async () => {
    const data = folder('bun')
    let out = ''
    const child = spawn(join(bunPackage, 'bin', 'orca-ide'), ['serve', '--json', '--port', '0'], {
      env: cleanEnv(data),
      cwd: data,
      stdio: ['ignore', 'pipe', 'inherit']
    })
    child.stdout.on('data', (d) => (out += d))
    const line = await waitFor('the Bun server', () =>
      out.split('\n').find((l) => l.includes('orca_server_ready') && l.endsWith('}'))
    )
    const list = processes().filter((p) => p.command.includes(build.node))
    check(
      list.length > 0 && list.every((p) => !p.command.includes('semi-space-size=8')),
      'Bun server: no process of it gets the flag',
      list.map((p) => p.command.slice(0, 250))
    )
    await checkInheritance('Bun server', JSON.parse(line), data, [])
  })
  process.exit(failed ? 1 : 0)
}

const build = layOut(join(LAB, 'released'), join(LAB, 'js-on'), join(work, 'server'))
await attempt('orca serve', async () => {
  const data = folder('serve')
  const { ready } = await startServe(build, data)
  const server = serverOf(build)
  check(server.command.includes(FLAG), 'orca serve', server.command)
  await checkInheritance('orca serve', ready, data, [server.pid])
})
await attempt('SSH start', async () => {
  const { ready } = await startSsh(build, folder('ssh'))
  const server = serverOf(build)
  check(server.command.includes(FLAG), 'SSH start', server.command)
  await checkInheritance('SSH start', ready, join(work, 'ssh'), [server.pid])
})
await attempt('another Node', async () => {
  const data = folder('other')
  const child = spawn(process.execPath, [join(build.slot, 'orcad.js'), '--json', '--port', '0'], {
    env: cleanEnv(data),
    cwd: data,
    stdio: ['ignore', 'pipe', 'inherit']
  })
  let out = ''
  child.stdout.on('data', (d) => (out += d))
  await waitFor('the server behind another Node', () => out.includes('orca_server_ready'))
  const server = processes().find((p) => p.parent === child.pid && p.command.includes('orcad.js'))
  check(
    server?.command.startsWith(build.node) && server.command.includes(FLAG),
    'start through another Node',
    server?.command
  )
})
if (WINDOWS) {
  // --supervise is refused on Windows, so after a crash the same start runs again on the same profile.
  for (const [step, start] of [
    ['orca serve', startServe],
    ['SSH start', startSsh]
  ]) {
    await attempt(`${step} again`, async () => {
      const data = folder(`again-${step.replace(' ', '-')}`)
      await start(build, data)
      const first = serverOf(build)
      process.kill(first.pid, 'SIGKILL')
      await waitFor(
        'the end of the first server',
        () => !processes().some((p) => p.pid === first.pid)
      )
      await start(build, data)
      const second = serverOf(build)
      check(
        second.pid !== first.pid && second.command.includes(FLAG),
        `${step}: started again after the server was killed`,
        { before: first.command, after: second.command }
      )
    })
  }
} else {
  await attempt('crash', async () => {
    const data = folder('crash')
    await startServe(build, data, ['--supervise'])
    const first = serverOf(build)
    process.kill(first.pid, 'SIGKILL')
    const second = await waitFor('a restarted server', () => {
      const next = serverOf(build)
      return next.pid !== first.pid && next
    })
    check(second.command.includes(FLAG), 'restart after a crash', {
      before: first.command,
      after: second.command
    })
  })
}
if (process.platform === 'linux') {
  await attempt('update', async () => {
    const data = folder('update')
    // The supervisor updates only a server tarball, known by its command and a VERSION naming the slot.
    mkdirSync(join(build.root, 'bin'), { recursive: true })
    writeFileSync(join(build.root, 'bin', 'orca-ide'), '')
    const versionFile = join(build.root, 'VERSION')
    writeFileSync(
      versionFile,
      readFileSync(versionFile, 'utf8').replace(/^orcad\s.*$/m, `orcad ${build.version}`)
    )
    // Another build's bytes, because an update needs another version; the PR's supervisor starts it.
    const { log } = await startServe(build, data, ['--supervise'])
    const first = serverOf(build)
    const next = layOut(join(LAB, 'released'), join(LAB, 'js-off'), join(work, 'next'))
    const { version } = next
    const remote = join(data, '.orca-remote')
    const slot = join(remote, `orcad-${version}`)
    mkdirSync(remote, { recursive: true, mode: 0o700 })
    cpSync(next.slot, slot, { recursive: true })
    cpSync(join(build.root, 'runtimes'), join(remote, 'runtimes'), { recursive: true })
    writeFileSync(join(slot, '.install-complete'), '')
    const buildHash = createHash('sha256')
      .update(readFileSync(join(slot, 'orcad.js')))
      .digest('hex')
      .slice(0, 16)
    writeFileSync(
      join(remote, readFileSync(join(LAB, 'pending-filename'), 'utf8').trim()),
      JSON.stringify({
        schemaVersion: 1,
        candidateVersion: version,
        candidateAppVersion: '1.4.999',
        buildHash,
        fromVersion: '1.4.327',
        requestedAt: new Date().toISOString(),
        incumbentPid: first.pid
      }),
      { mode: 0o600 }
    )
    process.kill(first.pid, 'SIGTERM')
    const second = await waitFor('the updated server', () => serverOf({ slot }), 240_000).catch(
      (error) => {
        throw new Error(`${error.message} ${log()}`)
      }
    )
    check(second.command.includes(FLAG), 'self-update', {
      before: first.command,
      after: second.command
    })
    await sleep(15_000)
    const active = existsSync(join(remote, 'orcad-active.json'))
      ? JSON.parse(readFileSync(join(remote, 'orcad-active.json'), 'utf8'))
      : null
    check(active?.active === version, 'self-update: the new version was committed', {
      active,
      log: log().slice(-1500)
    })
  })
  await attempt('appimage', async () => {
    const data = folder('appimage')
    const child = spawn(
      process.execPath,
      [join(LAB, 'appimage-driver.cjs'), process.env.ORCA_APPIMAGE, data, '1.4.327'],
      { env: cleanEnv(data), stdio: ['ignore', 'pipe', 'pipe'] }
    )
    let out = ''
    child.stdout.on('data', (d) => (out += d))
    child.stderr.on('data', (d) => (out += d))
    await waitFor(
      'the terminal service',
      () => {
        if (out.includes('EXIT')) {
          throw new Error(out)
        }
        return out.includes('READY')
      },
      60_000
    ).catch((error) => {
      throw new Error(`${error.message} ${out}`)
    })
    const daemon = processes().find(
      (p) => /\.mount_[^ ]*orca-ide /.test(p.command) && p.command.includes('flag-check')
    )
    check(daemon?.command.includes('--max-semi-space-size=4'), 'AppImage fallback: ready, with 4', {
      command: daemon?.command.slice(0, 700),
      out: out.slice(0, 500)
    })
    const limit = execFileSync(
      process.env.ORCA_APPIMAGE,
      [
        '--max-semi-space-size=4',
        '-e',
        'console.log(JSON.stringify(process.execArgv))',
        '--',
        '--no-sandbox'
      ],
      { env: cleanEnv(data), encoding: 'utf8' }
    )
    check(limit.includes('--max-semi-space-size=4'), 'AppImage passes the flag to its Node', limit)
  })
}
console.log(failed ? 'FAILED' : `ALL PASSED ${MAC ? 'mac' : process.platform}`)
process.exit(failed ? 1 : 0)
