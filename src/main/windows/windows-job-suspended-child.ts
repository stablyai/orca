import type { ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { connect, Socket } from 'node:net'
import { PassThrough } from 'node:stream'
import { resolveSpawn } from '@orca/process-host/spawn-resolution'
import { quoteWindowsArgumentLikeLibuv } from '@orca/process-host/windows-command-line'
import type { ProcessSpec } from '@orca/process-host/process-spec'
import { detachInheritedReadable } from '../provider-process/provider-child'
import type { WindowsJobObjectApi } from './windows-job-object'

const ERROR_FILE_NOT_FOUND = 2
const ERROR_PATH_NOT_FOUND = 3
const ERROR_DIRECTORY = 267
const MISSING_PATH_ERRORS: ReadonlySet<number> = new Set([
  ERROR_FILE_NOT_FOUND,
  ERROR_PATH_NOT_FOUND,
  ERROR_DIRECTORY
])

/** Top-level so an inherited output socket retains no reference to its departed child. */
function destroyEndedSocket(this: Socket): void {
  this.destroy()
}

type SuspendedSpawnApi = Required<Pick<WindowsJobObjectApi, 'resumeSpawned' | 'terminateSpawned'>>

type SuspendedJobSpawn = {
  child: ChildProcess
  assigned: boolean
  /** Upper bound recorded while the root process handle still held its PID, before CloseHandle. */
  handleReleasedAtMs: () => number | null
}

// Variables libuv copies from Orca's own environment when a child's omits them.
const REQUIRED_ENV = [
  'HOMEDRIVE',
  'HOMEPATH',
  'LOGONSERVER',
  'PATH',
  'SYSTEMDRIVE',
  'SYSTEMROOT',
  'TEMP',
  'USERDOMAIN',
  'USERNAME',
  'USERPROFILE',
  'WINDIR'
]

function hasNul(value: string): boolean {
  return value.includes('\0')
}

/** CreateProcessW's block, built as Node builds it: case-insensitive keys, first sorted wins. */
function environmentBlock(env: NodeJS.ProcessEnv): string | null {
  const entries = new Map<string, string>()
  for (const key of Object.keys(env).sort()) {
    const value = env[key]
    if (value === undefined || entries.has(key.toUpperCase())) {
      continue
    }
    if (hasNul(key) || hasNul(value)) {
      return null
    }
    entries.set(key.toUpperCase(), `${key}=${value}`)
  }
  for (const key of REQUIRED_ENV) {
    const value = process.env[key]
    if (!entries.has(key) && value !== undefined && !hasNul(value)) {
      entries.set(key, `${key}=${value}`)
    }
  }
  return [...entries.keys()]
    .sort()
    .map((key) => entries.get(key))
    .join('\0')
}

/** The child's PATH, which libuv searches for its program (the addon does the same). */
function searchPath(env: NodeJS.ProcessEnv): string {
  const key = Object.keys(env)
    .sort()
    .find((name) => name.toUpperCase() === 'PATH')
  return (key ? env[key] : process.env.PATH) ?? ''
}

/** A started child as Node's ChildProcess presents it: pipes, exit and close, kill. */
class SuspendedJobChild extends EventEmitter {
  pid: number | undefined
  stdin: Socket | PassThrough | null = null
  stdout: Socket | PassThrough | null = null
  stderr: Socket | PassThrough | null = null
  stdio: [Socket | PassThrough | null, Socket | PassThrough | null, Socket | PassThrough | null] = [
    null,
    null,
    null
  ]
  exitCode: number | null = null
  signalCode: NodeJS.Signals | null = null
  killed = false
  connected = false
  private process: unknown = null
  private killSignal: NodeJS.Signals | null = null
  private releasedAtMs: number | null = null
  // The exit, stdout's close and stderr's close.
  private closesNeeded = 3
  private readonly onSocketClose = (): void => this.closed()

  constructor(
    private readonly api: SuspendedSpawnApi,
    readonly spawnfile: string,
    readonly spawnargs: string[]
  ) {
    super()
  }

  start(pid: number, handle: unknown, pipePrefix: string): void {
    this.pid = pid
    this.process = handle
    // Duplex named pipes allow both Node/libuv and Bun net.connect; allowHalfOpen keeps writes open.
    const stdin = connect({ path: `${pipePrefix}-0`, allowHalfOpen: true })
    const stdout = connect({ path: `${pipePrefix}-1` })
    const stderr = connect({ path: `${pipePrefix}-2` })
    this.stdin = stdin
    this.stdout = stdout
    this.stderr = stderr
    this.stdio = [stdin, stdout, stderr]
    let pending = 3
    let startupFailed = false
    const failed = (error: Error): void => {
      // All three pipes can fail, but Process Host handles one child error.
      if (startupFailed || this.killed || this.process === null) {
        return
      }
      startupFailed = true
      this.api.terminateSpawned(handle)
      this.emit('error', error)
    }
    for (const socket of this.stdio) {
      socket?.once('error', failed)
      socket?.once('connect', () => {
        socket.off('error', failed)
        pending -= 1
        if (pending === 0) {
          this.resume()
        }
      })
    }
    // Windows named pipes lack half-close; destroy on finish so stdin.end() delivers EOF.
    stdin.once('finish', destroyEndedSocket)
    for (const socket of [stdout, stderr]) {
      socket.once('end', destroyEndedSocket)
      socket.once('close', this.onSocketClose)
    }
  }

  failSyncStart(step: string, code: number): void {
    const stdin = new PassThrough()
    const stdout = new PassThrough()
    const stderr = new PassThrough()
    this.stdin = stdin
    this.stdout = stdout
    this.stderr = stderr
    this.stdio = [stdin, stdout, stderr]
    const error = Object.assign(
      new Error(`Suspended process launch failed at ${step} (Windows error ${code})`),
      { code: step === 'search' || MISSING_PATH_ERRORS.has(code) ? 'ENOENT' : 'UNKNOWN' }
    )
    queueMicrotask(() => {
      stdin.destroy()
      stdout.destroy()
      stderr.destroy()
      this.emit('error', error)
      this.emit('close', null, null)
    })
  }

  /** Detaches this child from an inherited pipe once its owner retires, leaving the pipe open and draining. */
  detachInheritedStream(stream: 'stdout' | 'stderr'): void {
    const socket = stream === 'stdout' ? this.stdout : this.stderr
    if (!socket) {
      return
    }
    socket.off('close', this.onSocketClose)
    detachInheritedReadable(socket)
  }

  private resume(): void {
    if (this.killed || this.exitCode !== null || this.process === null) {
      return
    }
    if (this.api.resumeSpawned(this.process)) {
      this.emit('spawn')
    } else {
      this.api.terminateSpawned(this.process)
    }
  }

  get handleReleasedAtMs(): number | null {
    return this.releasedAtMs
  }

  exited(code: number, releasedAtMs?: number): void {
    if (this.exitCode !== null || this.signalCode !== null) {
      return
    }
    this.process = null
    if (
      typeof releasedAtMs === 'number' &&
      Number.isSafeInteger(releasedAtMs) &&
      releasedAtMs > 0
    ) {
      this.releasedAtMs = releasedAtMs
    }
    if (this.killSignal) {
      this.signalCode = this.killSignal
    } else {
      this.exitCode = code
    }
    this.stdin?.destroy()
    this.emit('exit', this.exitCode, this.signalCode)
    this.closed()
  }

  private closed(): void {
    this.closesNeeded -= 1
    if (this.closesNeeded === 0) {
      this.emit('close', this.exitCode, this.signalCode)
    }
  }

  kill(signal: NodeJS.Signals | number = 'SIGTERM'): boolean {
    if (this.process === null) {
      return false
    }
    if (signal === 0) {
      return true
    }
    if (!this.api.terminateSpawned(this.process)) {
      return false
    }
    this.killed = true
    this.killSignal = typeof signal === 'string' ? signal : 'SIGTERM'
    return true
  }

  // The exit watch keeps the loop alive until exit, as a running child's handle does.
  ref(): void {
    for (const socket of this.stdio) {
      if (socket instanceof Socket) {
        socket.ref()
      }
    }
  }

  unref(): void {
    for (const socket of this.stdio) {
      if (socket instanceof Socket) {
        socket.unref()
      }
    }
  }
}

/** Resume only after pipe connection. Strict callers must treat null as launch failure. */
export function spawnSuspendedChildInJob(
  api: WindowsJobObjectApi,
  job: unknown,
  spec: ProcessSpec,
  {
    pipePrefix = `\\\\.\\pipe\\orca-agent-${process.pid}-${randomUUID()}`,
    requireNestedJob = false
  }: { pipePrefix?: string; requireNestedJob?: boolean } = {}
): SuspendedJobSpawn | null {
  const { resumeSpawned, terminateSpawned } = api
  const spawn = requireNestedJob ? api.spawnSuspendedWithJobList : api.spawnSuspendedInJob
  const stdio = spec.stdio ?? ['pipe', 'pipe', 'pipe']
  if (
    typeof spawn !== 'function' ||
    !resumeSpawned ||
    !terminateSpawned ||
    !Array.isArray(stdio) ||
    stdio.length !== 3 ||
    stdio.some((slot) => slot !== 'pipe')
  ) {
    return null
  }
  const resolved = resolveSpawn(spec, 'win32')
  const env = resolved.options.env ?? process.env
  const argv = [resolved.file, ...resolved.args]
  const environment = environmentBlock(env)
  if (environment === null || argv.some(hasNul)) {
    return null
  }
  const commandLine = argv
    .map((arg) =>
      resolved.options.windowsVerbatimArguments ? arg : quoteWindowsArgumentLikeLibuv(arg)
    )
    .join(' ')
  const child = new SuspendedJobChild({ resumeSpawned, terminateSpawned }, resolved.file, argv)
  const result = spawn(
    job,
    resolved.file,
    commandLine,
    typeof resolved.options.cwd === 'string' ? resolved.options.cwd : '',
    environment,
    searchPath(env),
    pipePrefix,
    (code, releasedAtMs) => child.exited(code, releasedAtMs)
  )
  if (!result.ok) {
    if (requireNestedJob) {
      const error = new Error(
        `Suspended process launch failed at ${result.step} (Windows error ${result.code})`
      )
      // Match libuv's ENOENT so a missing program or removed hidden probe cwd is handled as on main.
      if (
        (result.step === 'search' || result.step === 'create-process') &&
        MISSING_PATH_ERRORS.has(result.code)
      ) {
        throw Object.assign(error, { code: 'ENOENT' })
      }
      throw error
    }
    child.failSyncStart(result.step, result.code)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SuspendedJobChild carries the ChildProcess members provider launches read.
    return {
      child: child as unknown as ChildProcess,
      assigned: false,
      handleReleasedAtMs: () => child.handleReleasedAtMs
    }
  }
  child.start(result.pid, result.process, pipePrefix)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SuspendedJobChild carries the ChildProcess members provider launches read (pid, stdio, exit/close/error/spawn, kill).
  return {
    child: child as unknown as ChildProcess,
    assigned: result.assigned,
    handleReleasedAtMs: () => child.handleReleasedAtMs
  }
}
