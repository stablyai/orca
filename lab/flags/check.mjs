// LAB ONLY. Starts the released apps and servers their own way and prints each Orca process's real command line.
import { execFileSync, spawn } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const [out, ...wanted] = process.argv.slice(2)
const windows = process.platform === 'win32'
const mac = process.platform === 'darwin'
const VERSION = '1.4.327'
const NOISE = /check\.mjs|gen\.cjs|--type=(renderer|gpu-process|zygote)|crashpad/
const OURS =
  /daemon-entry|daemon-relay-entry|orcad|orca-internal-child|semi-space|--serve|bin[\\/]node/
const log = (row) => {
  console.log(JSON.stringify(row))
  appendFileSync(out, `${JSON.stringify(row)}\n`)
}

function processes() {
  if (windows) {
    const json = execFileSync(
      'powershell',
      [
        '-NoProfile',
        '-Command',
        '[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-CimInstance Win32_Process | Select ProcessId,ParentProcessId,CommandLine | ConvertTo-Json -Compress'
      ],
      { maxBuffer: 1 << 26, encoding: 'utf8' }
    )
    return JSON.parse(json).map((p) => ({
      pid: p.ProcessId,
      parent: p.ParentProcessId,
      command: p.CommandLine ?? ''
    }))
  }
  return execFileSync('ps', ['-axww', '-o', 'pid=,ppid=,command='], {
    maxBuffer: 1 << 26,
    encoding: 'utf8'
  })
    .split('\n')
    .map((line) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line))
    .filter(Boolean)
    .map((m) => ({ pid: +m[1], parent: +m[2], command: m[3] }))
}

const before = new Set(processes().map((p) => p.pid))
const started = () => processes().filter((p) => !before.has(p.pid))
const orca = () => started().filter((p) => OURS.test(p.command) && !NOISE.test(p.command))
const isDaemon = (p) => /daemon-entry/.test(p.command) && !/systemd-run/.test(p.command)

/** The desktop starts its terminal service with the first terminal. */
function openTerminal(data) {
  const folder = join(data, 'project')
  mkdirSync(folder, { recursive: true })
  return [
    ['repo', 'add', '--path', folder, '--kind', 'folder', '--json'],
    ['terminal', 'create', '--worktree', `path:${folder}`, '--json']
  ].map((args) => {
    try {
      return execFileSync(process.env.ORCA_CLI, args, {
        encoding: 'utf8',
        timeout: 60_000,
        env: { ...process.env, ORCA_USER_DATA: data, ORCA_USER_DATA_PATH: data }
      }).slice(0, 500)
    } catch (error) {
      return `${error.message} ${error.stdout} ${error.stderr}`.slice(0, 900)
    }
  })
}

async function step(name, program, args, env = {}, options = {}) {
  if (wanted.length > 0 && !wanted.includes(name)) {
    return
  }
  const data = options.data ?? join(tmpdir(), `flags-${name}`)
  mkdirSync(data, { recursive: true })
  const child = spawn(program, options.terminal ? [...args, `--user-data-dir=${data}`] : args, {
    env: {
      ...process.env,
      ORCA_USER_DATA: data,
      ORCA_USER_DATA_PATH: data,
      ORCA_BACKGROUND_LAUNCH: '1',
      ORCA_TELEMETRY_DISABLED: '1',
      DO_NOT_TRACK: '1',
      ...env
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    ...options.spawn
  })
  let text = ''
  for (const stream of [child.stdout, child.stderr]) {
    stream.on('data', (d) => (text = (text + d).slice(-6000)))
  }
  child.on('error', (error) => (text += error.message))
  if (options.terminal) {
    await delay(25_000)
    log({ step: name, terminal: openTerminal(data) })
  }
  const until = Date.now() + 120_000
  while (Date.now() < until && !orca().some(isDaemon)) {
    await delay(2000)
  }
  await delay(8000)
  const found = orca()
  for (const p of found) {
    log({
      step: name,
      pid: p.pid,
      parent: p.parent,
      flag: /--max-semi-space-size=(\d+)/.exec(p.command)?.[1] ?? null,
      command: p.command.slice(0, 700)
    })
  }
  if (mac) {
    log({
      step: name,
      launchd: execFileSync('launchctl', ['list'], { encoding: 'utf8' })
        .split('\n')
        .filter((l) => l.includes('stably'))
    })
  }
  log({ step: name, daemon: found.some(isDaemon), output: text.slice(-2500) })
  for (let round = 0; round < 3; round++) {
    for (const p of started().filter(
      (q) => /orca|flags-/i.test(q.command) && q.pid !== process.pid
    )) {
      try {
        process.kill(p.pid, 'SIGKILL')
      } catch {
        // Already gone.
      }
    }
    await delay(2000)
  }
}

const gen = join(import.meta.dirname, 'gen.cjs')
/** The command a desktop sends over SSH to start the server in `slot`. */
async function remote(name, detach, slot, node, entry) {
  const data = join(tmpdir(), `flags-${name}`)
  const command = execFileSync(
    process.execPath,
    [gen, detach, slot, node, entry, VERSION, windows ? data.replaceAll('\\', '/') : data],
    { encoding: 'utf8' }
  )
  if (windows) {
    log({ step: name, sent: command })
    // The runner's job object forbids the breakaway an SSH login allows, so WMI starts it outside.
    const script = join(tmpdir(), 'ssh-start.cmd')
    writeFileSync(script, `@${command} > "${script}.log" 2>&1\r\n`)
    const create = `Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{CommandLine='cmd.exe /d /c "${script}"'} | Out-String; Start-Sleep 20; Get-Content "${script}.log"`
    await step(name, 'powershell', ['-NoProfile', '-Command', create], {}, { data })
  } else {
    await step(name, '/bin/sh', ['-c', command], {}, { data })
  }
}

/** Finds the Node server slot that `orca serve` unpacked. */
function findSlot(root, depth = 7) {
  if (!existsSync(root) || depth === 0) {
    return null
  }
  const entries = readdirSync(root, { withFileTypes: true })
  if (entries.some((e) => e.name === 'orcad.js')) {
    return root
  }
  for (const e of entries) {
    const found = e.isDirectory() ? findSlot(join(root, e.name), depth - 1) : null
    if (found) {
      return found
    }
  }
  return null
}
function findNode(root, depth = 8) {
  for (const e of depth && existsSync(root) ? readdirSync(root, { withFileTypes: true }) : []) {
    const path = join(root, e.name)
    if (e.isFile() && e.name === (windows ? 'node.exe' : 'node')) {
      return path
    }
    const found = e.isDirectory() ? findNode(path, depth - 1) : null
    if (found) {
      return found
    }
  }
  return null
}

const NODE_ONLY = { ORCA_DISABLE_BUN_AOT_RUNTIME: '1' }
const SERVE = ['serve', '--port', '0', '--no-pairing']
const app = mac
  ? '/Applications/Orca.app/Contents/MacOS/Orca'
  : windows
    ? process.env.ORCA_APP
    : (process.env.ORCA_APP ?? '/opt/Orca/orca-ide')
const cli = process.env.ORCA_CLI
await step('desktop', app, mac || windows ? [] : ['--no-sandbox'], NODE_ONLY, { terminal: true })
await step('desktop-default', app, mac || windows ? [] : ['--no-sandbox'], {}, { terminal: true })
await step('serve', cli, SERVE, NODE_ONLY)
await step('serve-orcad', cli, SERVE, { ...NODE_ONLY, ORCA_SERVE_RUNTIME: 'orcad' })
const server = process.env.ORCA_SERVER_ROOT
if (server) {
  await step('server-package', join(server, 'bin', 'orca-ide'), SERVE)
}
if (process.env.ORCA_APPIMAGE) {
  await step('appimage', process.env.ORCA_APPIMAGE, ['--no-sandbox'], NODE_ONLY, { terminal: true })
}
if (wanted.length > 0) {
  process.exit(0)
}
const root = server ?? join(tmpdir(), 'flags-serve-orcad')
const slot = server ? join(server, 'orcad') : (findSlot(root) ?? findSlot(join(homedir(), '.orca')))
const node = findNode(server ? join(server, 'runtimes') : root)
log({ slot, node })
if (slot && node) {
  await remote('ssh', 'nohup', slot, node, join(slot, 'orcad.js'))
  if (process.platform === 'linux') {
    await remote('wsl', 'setsid', slot, node, join(slot, 'orcad.js'))
  }
}
process.exit(0)
