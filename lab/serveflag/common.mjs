// LAB ONLY. Lays a build's JavaScript over a released server slot, starts it, and finds its processes.
import { execFileSync, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { delimiter, dirname, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

export const LAB = import.meta.dirname
export const WINDOWS = process.platform === 'win32'
export const MAC = process.platform === 'darwin'
export const FLAG = '--max-semi-space-size=8'

/** `source` holds a released `orcad` slot and `runtimes`; `js` is one build's JavaScript. */
export function layOut(source, js, target) {
  cpSync(join(source, 'runtimes'), join(target, 'runtimes'), { recursive: true })
  cpSync(join(source, 'orcad'), join(target, 'orcad'), { recursive: true })
  cpSync(js, join(target, 'orcad'), { recursive: true })
  cpSync(join(LAB, 'selection'), join(target, 'out', 'main', 'orcad'), { recursive: true })
  writeFileSync(join(target, 'VERSION'), readFileSync(join(LAB, 'VERSION')))
  const runtime = readdirSync(join(target, 'runtimes')).find((d) => d.startsWith('node-'))
  const node = join(target, 'runtimes', runtime, ...(WINDOWS ? ['node.exe'] : ['bin', 'node']))
  // The slot's version names its bytes, so ask the build itself for its new one.
  const probe = execFileSync(
    node,
    [join(target, 'orcad', 'orcad-server.js'), '--orcad-startup-preflight', randomUUID()],
    { env: cleanEnv(join(target, 'probe')), encoding: 'utf8' }
  )
  const { artifactVersion } = JSON.parse(probe.split('\n').find((l) => l.startsWith('{')))
  writeFileSync(join(target, 'orcad', '.version'), `${artifactVersion}\n`)
  return {
    root: target,
    version: artifactVersion,
    slot: join(target, 'orcad'),
    node,
    cli: join(target, 'orcad', 'out', 'cli', 'index.js')
  }
}

export function processes() {
  if (WINDOWS) {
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

export function cleanEnv(data, extra = {}) {
  const home = join(data, 'home')
  mkdirSync(home, { recursive: true })
  const keep = WINDOWS
    ? Object.fromEntries(
        Object.entries(process.env).filter(([k]) => !/^(ORCA|ELECTRON|NODE_|BUN_)/i.test(k))
      )
    : {
        HOME: home,
        USER: process.env.USER,
        SHELL: '/bin/bash',
        LANG: 'C.UTF-8',
        TERM: 'xterm-256color',
        BASH_SILENCE_DEPRECATION_WARNING: '1',
        ...(process.env.XDG_RUNTIME_DIR ? { XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR } : {})
      }
  const path = [
    dirname(process.execPath),
    WINDOWS ? process.env.PATH : '/usr/bin:/bin:/usr/sbin'
  ].join(delimiter)
  return {
    ...keep,
    PATH: path,
    ELECTRON_RUN_AS_NODE: '1',
    ORCA_USER_DATA: data,
    ORCA_USER_DATA_PATH: data,
    ORCA_BACKGROUND_LAUNCH: '1',
    ORCA_TELEMETRY_DISABLED: '1',
    DO_NOT_TRACK: '1',
    ...extra
  }
}

/** Waits until `read()` holds the server's ready line. */
async function readiness(read, what, ms = 120_000) {
  const until = Date.now() + ms
  while (Date.now() < until) {
    const line = read()
      .split('\n')
      .find((l) => l.includes('orca_server_ready') && l.trim().endsWith('}'))
    if (line) {
      return JSON.parse(line)
    }
    await sleep(200)
  }
  throw new Error(`${what} did not get ready: ${read().slice(-2000)}`)
}

/** Starts the way `orca serve` does: the CLI picks the runtime and starts the server. */
export async function startServe(build, data, extra = [], env = {}) {
  let out = ''
  let err = ''
  const child = spawn(build.node, [build.cli, 'serve', '--json', '--port', '0', ...extra], {
    env: cleanEnv(data, env),
    cwd: data,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: !WINDOWS,
    windowsHide: true
  })
  child.stdout.on('data', (d) => (out += d))
  child.stderr.on('data', (d) => (err = (err + d).slice(-4000)))
  const ready = await readiness(() => out, `orca serve in ${build.root}: ${err}`).catch((error) => {
    throw new Error(`${error.message} ${err}`)
  })
  return { ready, cli: child, log: () => err }
}

/** Starts the way a desktop does over SSH. `command` comes from the build's own launch code. */
export async function startSsh(build, data) {
  mkdirSync(data, { recursive: true })
  // The last start's ready line would name a closed port.
  rmSync(join(build.slot, '.orcad-readiness'), { force: true })
  const command = execFileSync(
    process.execPath,
    [
      join(LAB, 'ssh-command.cjs'),
      'nohup',
      build.slot,
      build.node,
      join(build.slot, 'orcad.js'),
      '1.4.329',
      WINDOWS ? data.replaceAll('\\', '/') : data
    ],
    { encoding: 'utf8' }
  )
  if (WINDOWS) {
    // The runner's job object forbids the breakaway an SSH login allows, so WMI starts it outside.
    const script = join(data, 'ssh-start.cmd')
    writeFileSync(
      script,
      `@set ORCA_BACKGROUND_LAUNCH=1\r\n@set ORCA_TELEMETRY_DISABLED=1\r\n@set DO_NOT_TRACK=1\r\n@set PATH=${dirname(process.execPath)};%PATH%\r\n@${command} > "${script}.log" 2>&1\r\n`
    )
    execFileSync('powershell', [
      '-NoProfile',
      '-Command',
      `Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{CommandLine='cmd.exe /d /c "${script}"'} | Out-Null`
    ])
  } else {
    execFileSync('/bin/sh', ['-c', command], { env: cleanEnv(data), cwd: data })
  }
  const file = join(build.slot, '.orcad-readiness')
  const ready = await readiness(
    () => (existsSync(file) ? readFileSync(file, 'utf8') : ''),
    `SSH start in ${build.root}`
  )
  const log = join(build.slot, 'orcad.log')
  return {
    ready,
    cli: null,
    log: () => (existsSync(log) ? readFileSync(log, 'utf8').slice(-4000) : '')
  }
}

/** The server process of a build: its launcher with server arguments, not the CLI or a helper. */
export function serverOf(build, list = processes()) {
  const mine = list.filter(
    ({ command }) =>
      command.replaceAll('\\', '/').includes(`${build.slot.replaceAll('\\', '/')}/orcad.js`) &&
      /--(bind|json)/.test(command) &&
      !/windows-breakaway-launch|cmd\.exe|\bsh -c/.test(command)
  )
  if (mine.length !== 1) {
    throw new Error(`${mine.length} servers run from ${build.slot}: ${JSON.stringify(mine)}`)
  }
  return mine[0]
}

export function killAll(needle) {
  for (const p of processes()) {
    const command = p.command.replaceAll('\\', '/')
    if (
      p.pid !== process.pid &&
      command.includes(needle.replaceAll('\\', '/')) &&
      !/bench\.mjs|starts\.mjs|slow\.mjs|proxy\.mjs/.test(command)
    ) {
      try {
        process.kill(p.pid, 'SIGKILL')
      } catch {
        // Already gone.
      }
    }
  }
}

export const powershell = (script) =>
  execFileSync('powershell', ['-NoProfile', '-Command', script], { encoding: 'utf8' }).trim()

/** MB of the server; `peak` since its start. */
export function memory(pid) {
  if (WINDOWS) {
    const [priv, peak, ws, peakWs] = powershell(
      `$p=Get-Process -Id ${pid}; "$($p.PrivateMemorySize64) $($p.PeakPagedMemorySize64) $($p.WorkingSet64) $($p.PeakWorkingSet64)"`
    )
      .split(' ')
      .map((x) => +x / 2 ** 20)
    return { now: priv, peak, ws, peakWs }
  }
  if (MAC) {
    const text = execFileSync('sudo', ['/usr/bin/footprint', '-f', 'bytes', '-p', String(pid)], {
      encoding: 'utf8'
    })
    const read = (name) => +new RegExp(`${name}:\\s+(\\d+)`).exec(text)[1] / 2 ** 20
    return { now: read('phys_footprint'), peak: read('phys_footprint_peak') }
  }
  const rollup = readFileSync(`/proc/${pid}/smaps_rollup`, 'utf8')
  const status = readFileSync(`/proc/${pid}/status`, 'utf8')
  const read = (text, name) => +new RegExp(`^${name}:\\s+(\\d+)`, 'm').exec(text)[1] / 1024
  return { now: read(rollup, 'Pss'), peak: read(status, 'VmHWM'), rss: read(status, 'VmRSS') }
}
