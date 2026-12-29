#!/usr/bin/env node
// Installs a server-only tarball the documented way, starts `orca serve --recipe-json`, then pairs a
// second CLI profile with the printed code. Uses only node: builtins so the archive's own Node can run it
// on an image that has nothing else.
//   node smoke-orcad-server-artifact.mjs --archive out/orca-server/orca-server-linux-x64.tar.gz [--browser /usr/bin/google-chrome]
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, isAbsolute, join, resolve } from 'node:path'

const argv = process.argv.slice(2)
const archiveArg = argv[argv.indexOf('--archive') + 1]
if (!argv.includes('--archive') || !archiveArg) {
  fail('Usage: smoke-orcad-server-artifact.mjs --archive <orca-server-*.tar.gz>')
}
const archive = resolve(archiveArg)
/** A Chromium for the server to drive, which it can do only with the bundled driver. */
const browser = argv.includes('--browser') ? argv[argv.indexOf('--browser') + 1] : null
if (
  browser !== null &&
  !(browser && isAbsolute(browser) && statSync(browser, { throwIfNoEntry: false })?.isFile())
) {
  fail(`--browser needs the full path of a browser program, not ${JSON.stringify(browser ?? '')}`)
}
const BROWSER_START_LIMIT_MS = 60_000
// Longer than the server's first background work after it is ready.
const QUIET_SERVER_MS = 10_000
const work = realpathSync(mkdtempSync(join(tmpdir(), 'orca-server-smoke-')))
const install = join(work, 'install')
const projectRoot = join(work, 'project')
const serverProfile = join(work, 'server-profile')
const clientProfile = join(work, 'client-profile')
// Linux names the CLI orca-ide, like the desktop package.
const orca = join(install, 'bin', 'orca-ide')

try {
  verifyChecksum()
  for (const dir of [install, projectRoot, serverProfile, clientProfile]) {
    mkdirSync(dir, { recursive: true })
  }
  execFileSync('tar', ['-xzf', archive, '-C', install, '--strip-components=1'], {
    stdio: 'inherit'
  })
  const version = run([orca, '--version'], serverProfile)
  assert(version.status === 0, `orca --version failed:\n${version.stderr}`)
  console.log(`installed ${version.stdout.trim()}`)

  const serverTargetPath = join(install, 'orcad', '.server-target')
  const serverTarget = existsSync(serverTargetPath)
    ? readFileSync(serverTargetPath, 'utf8').trim()
    : ''
  const expectsTerminalHost =
    /^linux-.*-glibc$/.test(serverTarget) || existsSync(join(install, 'orcad', '.build-hash'))
  const terminalHost = join(install, 'orcad', 'bin', 'orca-terminal-host')
  if (expectsTerminalHost) {
    const hostVersion = spawnSync(terminalHost, ['--version'], {
      encoding: 'utf8',
      timeout: 10_000
    })
    assert(
      hostVersion.status === 0 &&
        /^orca-terminal-host \d+\.\d+\.\d+/.test((hostVersion.stdout ?? '').trim()),
      `orca-terminal-host --version failed (status=${hostVersion.status}): ${hostVersion.stdout}${hostVersion.stderr}`
    )
    console.log(`PASS ${hostVersion.stdout.trim()}`)
  }

  const started = Date.now()
  const loads = recordServerFileLoads()
  const serve = run(
    [orca, 'serve', '--recipe-json', '--project-root', projectRoot, '--port', '0'],
    serverProfile,
    { timeout: 120_000, env: loads.env }
  )
  assert(serve.status === 0, `serve --recipe-json exited ${serve.status}:\n${serve.stderr}`)
  const recipe = JSON.parse(serve.stdout.trim().split('\n').at(-1))
  const pairingCode = recipe.pairingCode ?? recipe.connection?.pairingCode
  assert(
    typeof pairingCode === 'string' && pairingCode.length > 0,
    `no pairing code: ${serve.stdout}`
  )
  assert(
    (recipe.projectRoot ?? recipe.connection?.projectRoot) === projectRoot,
    `recipe JSON names another project root: ${serve.stdout}`
  )
  console.log(`PASS serve --recipe-json printed a pairing code in ${Date.now() - started} ms`)

  if (existsSync(join(install, 'orcad', 'orcad-server-start.js'))) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, QUIET_SERVER_MS)
    const loaded = loads.read()
    assert(loaded.includes('orcad-server-start.js'), `the server's file loads were not recorded`)
    const late = loaded.filter((file) => !/^orcad-server(-start|-module-runtime)?\.js$/.test(file))
    assert(
      late.length === 0,
      `a server without clients loaded ${late}; add the import that did to orcad-server-start-modules.json`
    )
    console.log('PASS a server without clients loads only its start files')
  }

  const status = run([orca, '--pairing-code', pairingCode, 'status', '--json'], clientProfile, {
    timeout: 60_000
  })
  assert(status.status === 0, `paired status failed:\n${status.stderr}\n${status.stdout}`)
  const result = JSON.parse(status.stdout).result ?? {}
  assert(
    result.runtime?.state === 'ready' && result.runtime?.reachable !== false,
    `paired client did not reach a ready server: ${status.stdout}`
  )
  console.log(
    `PASS a second profile paired and saw runtime ${result.runtime.runtimeId ?? ''} ready`
  )

  const added = run(
    [
      orca,
      '--pairing-code',
      pairingCode,
      'repo',
      'add',
      '--path',
      projectRoot,
      '--kind',
      'folder',
      '--json'
    ],
    clientProfile,
    { timeout: 60_000 }
  )
  assert(added.status === 0, `repo add failed:\n${added.stderr}\n${added.stdout}`)
  const term = run(
    [
      orca,
      '--pairing-code',
      pairingCode,
      'terminal',
      'create',
      '--worktree',
      `path:${projectRoot}`,
      '--json'
    ],
    clientProfile,
    { timeout: 60_000 }
  )
  assert(term.status === 0, `terminal create failed:\n${term.stderr}\n${term.stdout}`)
  const handle = JSON.parse(term.stdout).result?.terminal?.handle
  assert(typeof handle === 'string' && handle.length > 0, `no terminal handle: ${term.stdout}`)
  if (expectsTerminalHost && process.platform === 'linux') {
    const hostPid = findRunningTerminalHostPid(terminalHost)
    assert(hostPid !== null, `no running orca-terminal-host under ${install}`)
    console.log(`PASS smoke terminal ${handle} running on orca-terminal-host pid ${hostPid}`)
  }
  if (browser) {
    const ask = (...args) => {
      const command = [orca, '--pairing-code', pairingCode, 'browser', ...args]
      const target = ['--worktree', `path:${projectRoot}`, '--json']
      return run([...command, ...target], clientProfile, { timeout: 90_000 })
    }
    const answered = (name, done) => {
      assert(done.status === 0, `browser ${name} failed:\n${done.stderr}\n${done.stdout}`)
      return done.stdout
    }
    // The server answers browser_unavailable after 10 s while a slow browser is still starting.
    const asked = Date.now()
    let tries = 1
    let tab = ask('tab', 'create', '--url', 'about:blank')
    while (isBrowserUnavailable(tab) && Date.now() - asked < BROWSER_START_LIMIT_MS) {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000)
      tries++
      tab = ask('tab', 'create', '--url', 'about:blank')
    }
    const took = `${Date.now() - asked} ms, ${tries} ${tries === 1 ? 'try' : 'tries'}`
    answered(`tab (${took})`, tab)
    console.log(`PASS the server opened a browser tab in ${took}`)
    const answer = answered('eval', ask('eval', '--expression', "'smoke' + 6 * 7"))
    assert(answer.includes('smoke42'), `the page answered: ${answer}`)
    console.log('PASS the server drove a browser with its bundled driver')
  }
} finally {
  stopServersFrom(install)
  // SIGKILLed servers can still be exiting and writing while the larger install tree is removed.
  rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
}

function verifyChecksum() {
  const sums = `${archive}.sha256`
  if (!existsSync(sums)) {
    return
  }
  const [expected, name] = readFileSync(sums, 'utf8').trim().split(/\s+/)
  const actual = createHash('sha256').update(readFileSync(archive)).digest('hex')
  assert(name === basename(archive) && actual === expected, `${archive} does not match ${sums}`)
  console.log('PASS checksum')
}

// stderr goes to a file: the detached server keeps it open, and a pipe would hold spawnSync until timeout.
function run(command, profile, { timeout = 30_000, env: extraEnv = {} } = {}) {
  const [program, ...args] = command
  const log = join(work, `${basename(profile)}.stderr.log`)
  const fd = openSync(log, 'a')
  try {
    const env = {
      ...process.env,
      ORCA_USER_DATA_PATH: profile,
      ORCA_BACKGROUND_LAUNCH: '1',
      ...extraEnv
    }
    delete env.ORCA_TERMINAL_HOST_BIN
    delete env.ORCA_USE_RUST_PTY_HOST
    if (browser) {
      env.ORCA_BROWSER_EXECUTABLE = browser
    }
    const result = spawnSync(program, args, {
      cwd: projectRoot,
      encoding: 'utf8',
      timeout,
      stdio: ['ignore', 'pipe', fd],
      env
    })
    return { ...result, stderr: readFileSync(log, 'utf8').slice(-4000) }
  } finally {
    closeSync(fd)
  }
}

/** Lists the server code files that a Node server loads, from a script that Node runs first. */
function recordServerFileLoads() {
  const list = join(work, 'server-file-loads')
  const recorder = join(work, 'record-server-file-loads.cjs')
  writeFileSync(
    recorder,
    `const { basename } = require('node:path')
const { appendFileSync } = require('node:fs')
const { prototype } = require('node:module')
const compile = prototype._compile
prototype._compile = function (source, filename) {
  if (/^orcad-server.*\\.js$/.test(basename(filename))) {
    appendFileSync(${JSON.stringify(list)}, basename(filename) + '\\n')
  }
  return compile.apply(this, arguments)
}
`
  )
  return {
    env: { NODE_OPTIONS: `--require ${JSON.stringify(recorder)}` },
    read: () => (existsSync(list) ? readFileSync(list, 'utf8').split('\n').filter(Boolean) : [])
  }
}

function isBrowserUnavailable(done) {
  try {
    return JSON.parse(done.stdout).error?.code === 'browser_unavailable'
  } catch {
    return false
  }
}

function findRunningTerminalHostPid(binaryPath) {
  for (const entry of readdirSync('/proc')) {
    if (!/^\d+$/.test(entry)) {
      continue
    }
    try {
      const args = readFileSync(`/proc/${entry}/cmdline`, 'utf8').split('\0')
      if (args[0] === binaryPath) {
        return Number(entry)
      }
    } catch {}
  }
  return null
}

// --recipe-json leaves the server running on purpose; this smoke must not.
function stopServersFrom(dir) {
  const listing = spawnSync('ps', ['-eo', 'pid=,args='], { encoding: 'utf8' })
  for (const line of (listing.stdout ?? '').split('\n')) {
    const match = /^\s*(\d+)\s+(.*)$/.exec(line)
    if (match && match[2].includes(dir) && Number(match[1]) !== process.pid) {
      try {
        process.kill(Number(match[1]), 'SIGKILL')
      } catch {}
    }
  }
}

function assert(condition, message) {
  if (!condition) {
    fail(message)
  }
}

function fail(message) {
  console.error(`FAIL ${message}`)
  process.exitCode = 1
  throw new Error(message)
}
