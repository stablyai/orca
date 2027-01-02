import type { ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { connect, Socket } from 'node:net'
import { PassThrough } from 'node:stream'
import { resolveSpawn } from '@orca/process-host/spawn-resolution'
import { quoteWindowsArgumentLikeLibuv } from '@orca/process-host/windows-command-line'
import type { ProcessSpec } from '@orca/process-host/process-spec'
import {
  detachInheritedReadable,
  ignoreProviderTransportError,
  PROVIDER_SPAWN_TIMEOUT_MS
} from '../provider-process/provider-child'
import type { WindowsJobObjectApi, WindowsSuspendedSpawnResult } from './windows-job-object'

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

type SuspendedSpawnApi = Required<Pick<WindowsJobObjectApi, 'resumeSpawned' | 'terminateSpawned'>> &
  Pick<WindowsJobObjectApi, 'cancelSpawn'>

type SuspendedJobCreated = {
  assigned: boolean
  handleReleasedAtMs: () => number | null
}

type SuspendedJobSpawn = {
  child: ChildProcess
  assigned: boolean
  /** Upper bound recorded while the root process handle still held its PID, before CloseHandle. */
  handleReleasedAtMs: () => number | null
}

type ChildStream = Socket | PassThrough

function spawnErrorWithCode(message: string, code: string): Error & { code: string } {
  return Object.assign(new Error(message), { code })
}

function createAsyncSpawnError(step: string, code: number): Error & { code: string } {
  const errorCode = step === 'search' || MISSING_PATH_ERRORS.has(code) ? 'ENOENT' : 'UNKNOWN'
  return spawnErrorWithCode(
    `Suspended process launch failed at ${step} (Windows error ${code})`,
    errorCode
  )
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
  stdin: ChildStream | null = null
  stdout: ChildStream | null = null
  stderr: ChildStream | null = null
  stdio: [ChildStream | null, ChildStream | null, ChildStream | null] = [null, null, null]
  exitCode: number | null = null
  signalCode: NodeJS.Signals | null = null
  killed = false
  connected = false
  ready?: Promise<void>
  cancelStart?: () => boolean
  private process: unknown = null
  private pendingStart: unknown = null
  private startSettled = false
  private startupFailed = false
  private socketsPending = 0
  private earlySocketError: Error | null = null
  private startTimer: ReturnType<typeof setTimeout> | null = null
  private resolveReady: (() => void) | null = null
  private rejectReady: ((error: Error) => void) | null = null
  private killSignal: NodeJS.Signals | null = null
  private releasedAtMs: number | null = null
  // The exit, stdout's close and stderr's close.
  private closesNeeded = 3
  private closeEmitted = false
  private readonly onSocketClose = (): void => this.closed()
  private readonly onPipeError = (error: Error): void => {
    if (this.startSettled) {
      return
    }
    if (this.process === null) {
      // A socket that breaks before the native result arrives is not reported; the result,
      // cancel or timeout decides.
      this.earlySocketError ??= error
      return
    }
    this.failBeforeResume(error)
  }
  private readonly onPipeConnect = (): void => {
    this.socketsPending -= 1
    if (
      this.socketsPending === 0 &&
      this.process !== null &&
      !this.startupFailed &&
      !this.startSettled
    ) {
      this.resume()
    }
  }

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
    this.connectPipes(pipePrefix)
  }

  startAsync(start: unknown, pipePrefix: string): void {
    this.initAsyncState()
    this.pendingStart = start
    this.connectPipes(pipePrefix)
    this.startTimer = setTimeout(() => {
      this.startTimer = null
      this.cancelPendingStart(spawnErrorWithCode('Suspended process launch timed out', 'UNKNOWN'))
    }, PROVIDER_SPAWN_TIMEOUT_MS)
    this.startTimer.unref?.()
  }

  private setStreams(stdin: ChildStream, stdout: ChildStream, stderr: ChildStream): void {
    this.stdin = stdin
    this.stdout = stdout
    this.stderr = stderr
    this.stdio = [stdin, stdout, stderr]
  }

  private connectPipes(pipePrefix: string): void {
    // Duplex named pipes allow both Node/libuv and Bun net.connect; allowHalfOpen keeps writes open.
    const stdin = connect({ path: `${pipePrefix}-0`, allowHalfOpen: true })
    const stdout = connect({ path: `${pipePrefix}-1` })
    const stderr = connect({ path: `${pipePrefix}-2` })
    this.setStreams(stdin, stdout, stderr)
    this.socketsPending = 3
    for (const socket of [stdin, stdout, stderr]) {
      socket.on('error', this.onPipeError)
      socket.once('connect', this.onPipeConnect)
    }
    // Windows named pipes lack half-close; destroy on finish so stdin.end() delivers EOF.
    stdin.once('finish', destroyEndedSocket)
    for (const socket of [stdout, stderr]) {
      socket.once('end', destroyEndedSocket)
      socket.once('close', this.onSocketClose)
    }
  }

  failSyncStart(step: string, code: number): void {
    this.initAsyncState()
    this.setStreams(new PassThrough(), new PassThrough(), new PassThrough())
    queueMicrotask(() => {
      if (!this.startSettled) {
        this.failBeforePid(createAsyncSpawnError(step, code))
      }
    })
  }

  deliverAsyncResult(
    result: WindowsSuspendedSpawnResult,
    onCreated?: (created: SuspendedJobCreated) => void
  ): void {
    if (this.startSettled) {
      if (result.ok) {
        this.api.terminateSpawned(result.process)
      }
      return
    }
    this.pendingStart = null
    if (!result.ok) {
      this.failBeforePid(createAsyncSpawnError(result.step, result.code))
      return
    }
    this.pid = result.pid
    this.process = result.process
    onCreated?.({
      assigned: result.assigned,
      handleReleasedAtMs: () => this.handleReleasedAtMs
    })
    if (
      this.killed ||
      this.exitCode !== null ||
      this.signalCode !== null ||
      this.process === null
    ) {
      return
    }
    if (this.earlySocketError !== null) {
      this.failBeforeResume(this.earlySocketError)
    } else if (this.socketsPending === 0) {
      this.resume()
    }
  }

  private initAsyncState(): void {
    const { promise, resolve, reject } = Promise.withResolvers<void>()
    promise.catch(() => {})
    this.ready = promise
    this.resolveReady = resolve
    this.rejectReady = reject
    this.cancelStart = () => this.cancelPendingStart()
  }

  private clearStartTimer(): void {
    if (this.startTimer !== null) {
      clearTimeout(this.startTimer)
      this.startTimer = null
    }
  }

  private detachPipeListeners(keepNoopError: boolean, destroy = false): void {
    for (const socket of this.stdio) {
      if (!socket) {
        continue
      }
      socket.off('error', this.onPipeError)
      socket.off('connect', this.onPipeConnect)
      if (keepNoopError) {
        socket.off('error', ignoreProviderTransportError)
        socket.on('error', ignoreProviderTransportError)
      }
      if (destroy) {
        socket.off('close', this.onSocketClose)
        socket.off('finish', destroyEndedSocket)
        socket.off('end', destroyEndedSocket)
        socket.destroy()
      }
    }
  }

  private failBeforePid(error: Error): void {
    if (this.startSettled) {
      return
    }
    this.startSettled = true
    this.clearStartTimer()
    this.pendingStart = null
    this.detachPipeListeners(true, true)
    this.rejectReady?.(error)
    this.emit('error', error)
    this.emitCloseOnce()
  }

  private failBeforeResume(error: Error): void {
    if (this.startupFailed || this.killed || this.process === null) {
      return
    }
    this.startupFailed = true
    this.startSettled = true
    this.clearStartTimer()
    this.detachPipeListeners(true)
    this.api.terminateSpawned(this.process)
    this.rejectReady?.(error)
    this.emit('error', error)
  }

  private cancelPendingStart(reason?: Error): boolean {
    if (this.pid !== undefined || this.startSettled) {
      return false
    }
    const start = this.pendingStart
    this.pendingStart = null
    if (start !== null) {
      this.api.cancelSpawn?.(start)
    }
    this.failBeforePid(reason ?? spawnErrorWithCode('Suspended process launch canceled', 'UNKNOWN'))
    return true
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
    this.clearStartTimer()
    if (
      this.killed ||
      this.exitCode !== null ||
      this.signalCode !== null ||
      this.process === null
    ) {
      return
    }
    this.detachPipeListeners(false)
    this.startSettled = true
    if (this.api.resumeSpawned(this.process)) {
      this.resolveReady?.()
      this.emit('spawn')
    } else {
      this.api.terminateSpawned(this.process)
      if (this.rejectReady) {
        const error = spawnErrorWithCode('Suspended process resume failed', 'UNKNOWN')
        this.rejectReady(error)
        this.emit('error', error)
      }
    }
  }

  get handleReleasedAtMs(): number | null {
    return this.releasedAtMs
  }

  exited(code: number, releasedAtMs?: number): void {
    if (this.exitCode !== null || this.signalCode !== null) {
      return
    }
    this.clearStartTimer()
    this.process = null
    if (this.rejectReady && !this.startSettled) {
      this.startSettled = true
      this.detachPipeListeners(true)
      this.rejectReady(spawnErrorWithCode('Suspended process exited before resume', 'UNKNOWN'))
    }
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
      this.emitCloseOnce()
    }
  }

  private emitCloseOnce(): void {
    if (this.closeEmitted) {
      return
    }
    this.closeEmitted = true
    this.emit('close', this.exitCode, this.signalCode)
  }

  kill(signal: NodeJS.Signals | number = 'SIGTERM'): boolean {
    if (this.pid === undefined) {
      if (signal === 0) {
        return !this.startSettled
      }
      return this.cancelStart?.() ?? false
    }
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
    requireNestedJob = false,
    onCreated
  }: {
    pipePrefix?: string
    requireNestedJob?: boolean
    onCreated?: (created: SuspendedJobCreated) => void
  } = {}
): SuspendedJobSpawn | null {
  const { resumeSpawned, terminateSpawned, cancelSpawn } = api
  const stdio = spec.stdio ?? ['pipe', 'pipe', 'pipe']
  if (
    !resumeSpawned ||
    !terminateSpawned ||
    !Array.isArray(stdio) ||
    stdio.length !== 3 ||
    stdio.some((slot) => slot !== 'pipe') ||
    (requireNestedJob
      ? typeof api.spawnSuspendedWithJobList !== 'function'
      : typeof api.spawnSuspendedInJob !== 'function' || typeof cancelSpawn !== 'function')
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
  const cwd = typeof resolved.options.cwd === 'string' ? resolved.options.cwd : ''
  const pathEnv = searchPath(env)
  const child = new SuspendedJobChild(
    { resumeSpawned, terminateSpawned, cancelSpawn },
    resolved.file,
    argv
  )
  const onExit = (code: number, releasedAtMs?: number): void => child.exited(code, releasedAtMs)
  const spawnArgs = [
    job,
    resolved.file,
    commandLine,
    cwd,
    environment,
    pathEnv,
    pipePrefix,
    onExit
  ] as const
  let assigned = false
  if (requireNestedJob) {
    const result = api.spawnSuspendedWithJobList!(...spawnArgs)
    if (!result.ok) {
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
    child.start(result.pid, result.process, pipePrefix)
    assigned = result.assigned
  } else {
    const started = api.spawnSuspendedInJob!(...spawnArgs, (result) =>
      child.deliverAsyncResult(result, onCreated)
    )
    if (!started.ok) {
      child.failSyncStart(started.step, started.code)
    } else {
      child.startAsync(started.start, pipePrefix)
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SuspendedJobChild carries the ChildProcess members provider launches read (pid, stdio, exit/close/error/spawn, kill, ready, cancelStart).
  return {
    child: child as unknown as ChildProcess,
    assigned,
    handleReleasedAtMs: () => child.handleReleasedAtMs
  }
}
