import { execFile, spawn } from 'node:child_process'
import { mkdirSync, readdirSync, readFileSync, readlinkSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'

const runFile = promisify(execFile)
const READY_TIMEOUT_MS = 60_000
const EXIT_TIMEOUT_MS = 15_000

/** The handlers stay installed, so a second Ctrl-C can't skip the caller's cleanup. */
export function abortOnInterrupt(what) {
  const interruption = new AbortController()
  for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.on(name, () => interruption.abort(new Error(`${what} stopped by ${name}`)))
  }
  return interruption.signal
}

/** Nothing is inherited: an Orca terminal exports the developer's real data folder. */
export function createPrivateEnv(workDir) {
  const home = join(workDir, 'home')
  const userData = join(workDir, 'user-data')
  const temp = join(workDir, 'tmp')
  for (const dir of [home, userData, temp]) {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
  }
  return {
    PATH: '/usr/local/bin:/usr/bin:/bin',
    LANG: 'C.UTF-8',
    SHELL: '/bin/sh',
    HOME: home,
    TMPDIR: temp,
    ORCA_USER_DATA: userData,
    ORCA_USER_DATA_PATH: userData,
    ORCA_BACKGROUND_LAUNCH: '1',
    ORCA_TELEMETRY_DISABLED: '1',
    DO_NOT_TRACK: '1'
  }
}

export async function runStep(command, args, { cwd, env, signal }) {
  try {
    const { stdout } = await runFile(command, args, { cwd, env, signal, timeout: 60_000 })
    return stdout.trim()
  } catch (error) {
    signal.throwIfAborted()
    throw new Error(
      `[build-orcad-bun] step failed: ${args.join(' ')}: ${error.message} ${error.stdout ?? ''}`
    )
  }
}

export function exePath(pid) {
  try {
    return readlinkSync(`/proc/${pid}/exe`)
  } catch {
    return null
  }
}

/** `workDir` is this run's new private folder, so a match is a process it started. */
export function privatePids(workDir) {
  return readdirSync('/proc')
    .filter((name) => /^\d+$/.test(name))
    .filter((pid) => {
      try {
        return (
          exePath(pid)?.startsWith(`${workDir}/`) ||
          readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0').includes(`HOME=${workDir}/home`)
        )
      } catch {
        return false
      }
    })
    .map(Number)
}

export function signalAll(pids, signal) {
  for (const pid of pids) {
    try {
      process.kill(pid, signal)
    } catch {}
  }
}

export async function waitUntil(done, timeoutMs, signal) {
  const deadline = Date.now() + timeoutMs
  while (!done() && Date.now() < deadline) {
    await delay(50, undefined, { signal })
  }
  return done()
}

export async function killPrivateProcesses(workDir) {
  const stopped = await waitUntil(() => {
    const pids = privatePids(workDir)
    signalAll(pids, 'SIGKILL')
    return pids.length === 0
  }, EXIT_TIMEOUT_MS)
  if (!stopped) {
    console.error(`[build-orcad-bun] left processes running: ${privatePids(workDir).join(', ')}`)
  }
}

/** Starts a real server and waits until it is ready. The caller ends it with `killPrivateProcesses`. */
export async function startPrivateServer({ program, cwd, env, signal }) {
  const child = spawn(program, ['--port', '0', '--json', '--no-pairing'], {
    cwd,
    env,
    stdio: ['ignore', 'pipe', 'pipe']
  })
  let stdout = ''
  let stderr = ''
  let exited = false
  child.stdout.on('data', (chunk) => (stdout += chunk))
  child.stderr.on('data', (chunk) => (stderr += chunk))
  child.once('error', (error) => {
    stderr += error.message
    exited = true
  })
  child.once('exit', () => (exited = true))
  const ready = () => stdout.includes('"orca_server_ready"')
  await waitUntil(() => ready() || exited, READY_TIMEOUT_MS, signal)
  if (!ready()) {
    throw new Error(`[build-orcad-bun] server did not start: ${stdout} ${stderr}`)
  }
  return { child, hasExited: () => exited }
}
