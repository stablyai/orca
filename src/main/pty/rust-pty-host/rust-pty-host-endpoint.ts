import { spawnProcess } from '@orca/process-host'
import { createHash, randomBytes } from 'node:crypto'
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises'
import net from 'node:net'
import { dirname, join } from 'node:path'
import { resolveDaemonUnixSocketPath } from '../../daemon/endpoint/publication/daemon-socket-endpoint-path'
import { isRecord } from './rust-pty-wire'

const HOST_READY_TIMEOUT_MS = 8_000
const HOST_CONNECT_TIMEOUT_MS = 5_000
const HOST_READY_POLL_MS = 30
const CONNECT_RETRY_DELAY_MS = 25
const TRANSIENT_CONNECT_ERROR_CODES = new Set([
  'ENOENT',
  'EBUSY',
  'EPIPE',
  'ECONNREFUSED',
  'ECONNRESET'
])

export type RustPtyHostEndpoint = {
  socketPath: string
  tokenPath: string
  pidPath: string
}

export type RustPtyHostLaunchSpec = {
  program: string
  args: string[]
  env?: NodeJS.ProcessEnv
}

export type RustPtyHostLaunchWrapper = (program: string, args: string[]) => RustPtyHostLaunchSpec

export type DetachedRustPtyHostOptions = {
  wrapLaunch?: RustPtyHostLaunchWrapper
  /** False after a retiring listener closes means the caller can launch a fresh host. */
  claimExistingHost?: (pid: number, closed: Promise<void>) => Promise<boolean>
  onControllerChange?: (c: {
    hostPid: number | null
    commitOwner?: boolean
    cleanRelease?: boolean
  }) => unknown
  commitHostOwnership?: () => Promise<void>
  isOwnedByAnotherDaemon?: () => Promise<boolean>
}

export type DetachedRustPtySessionSummary = {
  ptyId: number
  pid: number
  ptsName?: string
  cols: number
  rows: number
  isAlive: boolean
  fgPgid: number
  hasJob: boolean
  usesSystemConpty: boolean
  meta?: string
}

export type DetachedRustPtyExitedSummary = {
  ptyId: number
  exitCode: number
  signal?: number
}

export type DetachedRustPtyHelloResult = {
  controllerEpoch: number
  nextPtyId: number
  pid: number
  sessions: DetachedRustPtySessionSummary[]
  exitedSessions: DetachedRustPtyExitedSummary[]
}

export function resolveDetachedRustPtyHostEndpoint(runtimeDir: string): RustPtyHostEndpoint {
  if (process.platform === 'win32') {
    const suffix = createHash('sha256').update(runtimeDir).digest('hex').slice(0, 12)
    return {
      socketPath: `\\\\.\\pipe\\orca-pty-host-v1-${suffix}`,
      tokenPath: join(runtimeDir, 'pty-host-v1.token'),
      pidPath: join(runtimeDir, 'pty-host-v1.pid')
    }
  }
  return {
    socketPath: resolveDaemonUnixSocketPath(runtimeDir, 'pty-host-v1.sock'),
    tokenPath: join(runtimeDir, 'pty-host-v1.token'),
    pidPath: join(runtimeDir, 'pty-host-v1.pid')
  }
}

async function ensureTokenFile(tokenPath: string): Promise<string> {
  await mkdir(dirname(tokenPath), { recursive: true, mode: 0o700 })
  try {
    const existing = (await readFile(tokenPath, 'utf8')).trim()
    if (existing.length >= 16) {
      return existing
    }
  } catch {
    // Token file does not exist yet.
  }
  const fresh = randomBytes(32).toString('hex')
  try {
    await writeFile(tokenPath, `${fresh}\n`, { mode: 0o600, flag: 'wx' })
    if (process.platform !== 'win32') {
      await chmod(tokenPath, 0o600).catch(() => {})
    }
    return fresh
  } catch (error) {
    if (isRecord(error) && error.code === 'EEXIST') {
      const existing = (await readFile(tokenPath, 'utf8')).trim()
      if (existing.length >= 16) {
        return existing
      }
      await writeFile(tokenPath, `${fresh}\n`, { mode: 0o600 })
      return fresh
    }
    throw error
  }
}

function tryConnectSocket(socketPath: string, timeoutMs: number): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(socketPath)
    let settled = false
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true
        socket.destroy()
        reject(new Error(`Timed out connecting to detached orca-terminal-host (${socketPath})`))
      }
    }, timeoutMs)
    timer.unref?.()
    socket.once('connect', () => {
      if (!settled) {
        settled = true
        clearTimeout(timer)
        resolve(socket)
      }
    })
    socket.once('error', (err) => {
      if (!settled) {
        settled = true
        clearTimeout(timer)
        socket.destroy()
        reject(err)
      }
    })
  })
}

async function probeEndpointReachable(socketPath: string): Promise<boolean> {
  try {
    const socket = await tryConnectSocket(socketPath, 500)
    socket.destroy()
    return true
  } catch {
    return false
  }
}

async function spawnAndAwaitDetachedRustPtyHost(
  endpoint: RustPtyHostEndpoint,
  spec: RustPtyHostLaunchSpec
): Promise<number | null> {
  const child = spawnProcess({
    program: spec.program,
    args: spec.args,
    ...(spec.env ? { env: spec.env } : {}),
    detached: true,
    stdio: 'ignore'
  })
  let exitedCode: number | null = null
  let spawnError: Error | null = null
  child.once('error', (err) => {
    spawnError = err
  })
  child.once('exit', (code) => {
    exitedCode = code ?? 1
  })
  child.unref()

  const deadline = Date.now() + HOST_READY_TIMEOUT_MS
  while (Date.now() < deadline) {
    if (spawnError) {
      throw spawnError
    }
    if (await probeEndpointReachable(endpoint.socketPath)) {
      return child.pid ?? null
    }
    // Exit code 2 means another host won the race and already bound the endpoint.
    if (exitedCode !== null && exitedCode !== 2) {
      throw new Error(`Detached orca-terminal-host exited early with code ${String(exitedCode)}`)
    }
    await new Promise((resolve) => setTimeout(resolve, HOST_READY_POLL_MS))
  }
  throw new Error(`Timed out waiting for detached orca-terminal-host at ${endpoint.socketPath}`)
}

/** The PID we launched, or null for an existing listener. A concurrent launch can still win the socket. */
export async function ensureDetachedRustPtyHostServer(
  endpoint: RustPtyHostEndpoint,
  binaryPath: string,
  options?: { idleTimeoutMs?: number; wrapLaunch?: RustPtyHostLaunchWrapper }
): Promise<number | null> {
  if (process.platform !== 'win32') {
    await mkdir(dirname(endpoint.socketPath), { recursive: true, mode: 0o700 })
  }
  await ensureTokenFile(endpoint.tokenPath)
  if (await probeEndpointReachable(endpoint.socketPath)) {
    return null
  }

  const args = [
    '--listen',
    endpoint.socketPath,
    '--token-file',
    endpoint.tokenPath,
    '--pid-file',
    endpoint.pidPath,
    // Keep pre- and post-handover Windows PTY descendants bound to orca-terminal-host's own kill-on-close job.
    ...(process.platform === 'win32' ? ['--kill-on-close-job'] : []),
    ...(options?.idleTimeoutMs ? ['--idle-timeout-ms', String(options.idleTimeoutMs)] : [])
  ]
  if (options?.wrapLaunch) {
    try {
      return await spawnAndAwaitDetachedRustPtyHost(endpoint, options.wrapLaunch(binaryPath, args))
    } catch (error) {
      if (await probeEndpointReachable(endpoint.socketPath)) {
        return null
      }
      console.warn(
        '[rust-pty-host] Scoped detached host launch failed; retrying plain:',
        error instanceof Error ? error.message : String(error)
      )
    }
  }
  return spawnAndAwaitDetachedRustPtyHost(endpoint, { program: binaryPath, args })
}

function isTransientConnectError(error: unknown): boolean {
  return (
    isRecord(error) &&
    typeof error.code === 'string' &&
    TRANSIENT_CONNECT_ERROR_CODES.has(error.code)
  )
}

export async function connectDetachedRustPtySocket(
  endpoint: RustPtyHostEndpoint,
  timeoutMs = HOST_CONNECT_TIMEOUT_MS
): Promise<{ socket: net.Socket; token: string }> {
  const token = (await readFile(endpoint.tokenPath, 'utf8')).trim()
  const deadline = Date.now() + timeoutMs
  let lastError: unknown = null
  for (;;) {
    const remainingMs = Math.max(100, deadline - Date.now())
    try {
      const socket = await tryConnectSocket(endpoint.socketPath, remainingMs)
      return { socket, token }
    } catch (error) {
      lastError = error
      if (!isTransientConnectError(error) || Date.now() + CONNECT_RETRY_DELAY_MS >= deadline) {
        throw lastError
      }
      await new Promise((resolve) => setTimeout(resolve, CONNECT_RETRY_DELAY_MS))
    }
  }
}

export function parseDetachedHelloResult(raw: unknown): DetachedRustPtyHelloResult | null {
  if (
    !isRecord(raw) ||
    typeof raw.controllerEpoch !== 'number' ||
    typeof raw.nextPtyId !== 'number'
  ) {
    return null
  }
  const sessions: DetachedRustPtySessionSummary[] = []
  if (Array.isArray(raw.sessions)) {
    for (const item of raw.sessions) {
      if (
        isRecord(item) &&
        typeof item.ptyId === 'number' &&
        typeof item.pid === 'number' &&
        typeof item.cols === 'number' &&
        typeof item.rows === 'number'
      ) {
        sessions.push({
          ptyId: item.ptyId,
          pid: item.pid,
          ...(typeof item.ptsName === 'string' ? { ptsName: item.ptsName } : {}),
          cols: item.cols,
          rows: item.rows,
          isAlive: item.isAlive === true,
          fgPgid: typeof item.fgPgid === 'number' ? item.fgPgid : 0,
          hasJob: item.hasJob === true,
          usesSystemConpty: item.usesSystemConpty === true,
          ...(typeof item.meta === 'string' ? { meta: item.meta } : {})
        })
      }
    }
  }
  const exitedSessions: DetachedRustPtyExitedSummary[] = []
  if (Array.isArray(raw.exitedSessions)) {
    for (const item of raw.exitedSessions) {
      if (isRecord(item) && typeof item.ptyId === 'number' && typeof item.exitCode === 'number') {
        exitedSessions.push({
          ptyId: item.ptyId,
          exitCode: item.exitCode,
          ...(typeof item.signal === 'number' ? { signal: item.signal } : {})
        })
      }
    }
  }
  return {
    controllerEpoch: raw.controllerEpoch,
    nextPtyId: raw.nextPtyId,
    pid: typeof raw.pid === 'number' ? raw.pid : 0,
    sessions,
    exitedSessions
  }
}
