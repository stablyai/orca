import { open } from 'node:fs/promises'
import { Socket } from 'node:net'
import type { Readable } from 'node:stream'
import { spawnProcess } from '@orca/process-host'
import { isRecord } from '#shared/validation/record'
import { installWindowsProcessPerformancePolicy } from '../power/windows-process-power'
import {
  PROVIDER_GROUP_REAP_TIMEOUT_MS,
  PROVIDER_OUTPUT_DRAIN_TIMEOUT_MS,
  PROVIDER_SUPERVISOR_REAP_NOW_SIGNAL
} from './provider-process-supervisor'
import { PROVIDER_SPAWN_FAILURE_MARKER } from './provider-spawn-failure-report'

type SupervisorSpec = {
  ownerPid: number
  cwd?: string
  nodeEnv: Record<string, string | undefined>
  ownerDeathFd?: number
  lifetime?: string
  closeRequest?: string
  stdinEndGraceMs: number
  sigtermGraceMs: number
}

type SpawnedProvider = ReturnType<typeof spawnProcess>

function parseSupervisorSpec(raw: string | undefined): SupervisorSpec {
  const parsed: unknown = JSON.parse(Buffer.from(raw ?? '', 'base64').toString())
  if (!isRecord(parsed)) {
    throw new Error('Invalid ORCA_PROVIDER_SUPERVISOR_SPEC')
  }
  const nodeEnv: Record<string, string | undefined> = {}
  if (isRecord(parsed.nodeEnv)) {
    for (const [key, value] of Object.entries(parsed.nodeEnv)) {
      nodeEnv[key] = typeof value === 'string' ? value : undefined
    }
  }
  return {
    ownerPid: Number(parsed.ownerPid),
    cwd: typeof parsed.cwd === 'string' ? parsed.cwd : undefined,
    nodeEnv,
    ownerDeathFd: typeof parsed.ownerDeathFd === 'number' ? parsed.ownerDeathFd : undefined,
    lifetime: typeof parsed.lifetime === 'string' ? parsed.lifetime : undefined,
    closeRequest: typeof parsed.closeRequest === 'string' ? parsed.closeRequest : undefined,
    stdinEndGraceMs: Number(parsed.stdinEndGraceMs),
    sigtermGraceMs: Number(parsed.sigtermGraceMs)
  }
}

function providerGroupExists(pid: number | undefined): boolean {
  if (!pid) {
    return false
  }
  try {
    process.kill(-pid, 0)
    return true
  } catch (error) {
    return Boolean(error && typeof error === 'object' && 'code' in error && error.code !== 'ESRCH')
  }
}

async function waitForProviderGroupExit(
  pid: number | undefined,
  timeoutMs: number,
  stopWaiting: () => boolean = () => false
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (providerGroupExists(pid)) {
    if (Date.now() >= deadline || stopWaiting()) {
      return false
    }
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  return true
}

async function reapOwnedProviderGroup(pid: number | undefined): Promise<boolean> {
  if (!pid) {
    return false
  }
  try {
    process.kill(-pid, 'SIGKILL')
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code !== 'ESRCH') {
      return false
    }
  }
  return waitForProviderGroupExit(pid, PROVIDER_GROUP_REAP_TIMEOUT_MS)
}

function finishWithProviderOutcome(code: number | null, signal: NodeJS.Signals | null): void {
  if (!signal) {
    process.exit(code ?? 1)
  }
  process.removeAllListeners(signal)
  process.kill(process.pid, signal)
}

function drainProviderOutput(child: SpawnedProvider | undefined): Promise<unknown> {
  const ended = (stream: Readable | null): Promise<void> | null => {
    if (!stream || stream.readableEnded || stream.destroyed) {
      return null
    }
    return new Promise<void>((resolve) => {
      stream.once('end', () => resolve())
      stream.once('close', () => resolve())
    })
  }
  const flushed = (stream: NodeJS.WriteStream): Promise<void> =>
    new Promise<void>((resolve) => {
      stream.write('', () => resolve())
    })
  const drained = Promise.all([ended(child?.stdout ?? null), ended(child?.stderr ?? null)]).then(
    () => Promise.all([flushed(process.stdout), flushed(process.stderr)])
  )
  return Promise.race([
    drained,
    new Promise((resolve) => setTimeout(resolve, PROVIDER_OUTPUT_DRAIN_TIMEOUT_MS))
  ])
}

function exitWithSpawnFailure(error: unknown, thrown: boolean): void {
  const code =
    error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
      ? error.code
      : 'UNKNOWN'
  const message =
    error && typeof error === 'object' && 'message' in error ? String(error.message) : String(error)
  const payload = `${PROVIDER_SPAWN_FAILURE_MARKER}${JSON.stringify({ thrown, code, message })}\n`
  process.stderr.write(payload, () => process.exit(127))
}

function wireOwnerWatch(
  ownerFd: number | null,
  ownerGone: () => boolean,
  onOwnerGone: () => void
): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null
  let ownerPipe: Socket | null = null
  let closed = false

  if (ownerFd !== null) {
    try {
      ownerPipe = new Socket({ fd: ownerFd, readable: true, writable: false })
      ownerPipe.unref()
      for (const ev of ['end', 'close', 'error'] as const) {
        ownerPipe.once(ev, onOwnerGone)
      }
      ownerPipe.resume()
      if (ownerGone()) {
        onOwnerGone()
      }
    } catch {
      ownerPipe = null
    }
  }
  if (!ownerPipe) {
    const poll = (): void => {
      if (closed) {
        return
      }
      if (ownerGone()) {
        onOwnerGone()
        return
      }
      timer = setTimeout(poll, 100)
      timer.unref()
    }
    timer = setTimeout(poll, 100)
    timer.unref()
  }

  return () => {
    closed = true
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
    if (ownerPipe) {
      try {
        ownerPipe.destroy()
      } catch {}
      ownerPipe = null
    }
  }
}

function buildProviderEnv(spec: SupervisorSpec): Record<string, string | undefined> {
  const childEnv: Record<string, string | undefined> = { ...process.env, ...spec.nodeEnv }
  delete childEnv.ORCA_PROVIDER_SUPERVISOR_SPEC
  if (spec.nodeEnv.ELECTRON_RUN_AS_NODE === undefined) {
    delete childEnv.ELECTRON_RUN_AS_NODE
  }
  delete childEnv.BUN_BE_BUN
  return childEnv
}

function pipeProviderStreams(spawnedChild: SpawnedProvider): void {
  if (!spawnedChild.pid || !spawnedChild.stdin || !spawnedChild.stdout || !spawnedChild.stderr) {
    return
  }
  process.stdin.pipe(spawnedChild.stdin)
  spawnedChild.stdout.pipe(process.stdout)
  spawnedChild.stderr.pipe(process.stderr)
  for (const stream of [
    process.stdin,
    process.stdout,
    process.stderr,
    spawnedChild.stdin,
    spawnedChild.stdout,
    spawnedChild.stderr
  ]) {
    stream.on('error', () => {})
  }
}

function reportProviderPgid(spawnedChild: SpawnedProvider): void {
  const disconnect = (): void => {
    try {
      process.disconnect()
    } catch {}
  }
  try {
    if (spawnedChild.pid) {
      process.send?.({ pgid: spawnedChild.pid }, undefined, undefined, disconnect)
    } else {
      disconnect()
    }
  } catch {
    disconnect()
  }
}

/** An AOT program's `provider-supervisor -- <command> [...args]`, which `supervisedPosixLaunch` starts. */
export async function superviseProvider(): Promise<void> {
  installWindowsProcessPerformancePolicy()
  const args = process.argv.slice(4)
  process.argv = [process.execPath, ...args]
  const spec = parseSupervisorSpec(process.env.ORCA_PROVIDER_SUPERVISOR_SPEC)
  const [providerCommand = '', ...providerArgs] = args

  const ownerGone = (): boolean => process.ppid !== spec.ownerPid
  if (ownerGone()) {
    process.exit(1)
  }

  let ownerShutdownTimer: ReturnType<typeof setTimeout> | null = null
  let closeOwnerWatch: () => void = () => {}
  let settling = false
  let sigtermGraceCut = false
  let providerExited = false
  let child: SpawnedProvider | undefined

  const stopProviderGroup = (receivedSignal: NodeJS.Signals | null): void => {
    if (settling) {
      return
    }
    settling = true
    closeOwnerWatch()
    if (ownerShutdownTimer) {
      clearTimeout(ownerShutdownTimer)
    }
    const pid = child?.pid
    if (pid) {
      try {
        process.kill(-pid, 'SIGTERM')
      } catch {}
    }
    const graceOver = (): boolean =>
      sigtermGraceCut || (spec.lifetime === 'one-shot' && providerExited)
    void waitForProviderGroupExit(pid, spec.sigtermGraceMs, graceOver)
      .then((exited) => exited || reapOwnedProviderGroup(pid))
      .then((reaped) => {
        if (!reaped) {
          process.exit(1)
        }
        finishWithProviderOutcome(137, receivedSignal)
      })
  }

  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) {
    process.on(signal, () => stopProviderGroup(signal))
  }
  process.on(PROVIDER_SUPERVISOR_REAP_NOW_SIGNAL, () => {
    sigtermGraceCut = true
    stopProviderGroup('SIGTERM')
  })

  const reports = typeof process.send === 'function'
  const ownerFd =
    typeof spec.ownerDeathFd === 'number' &&
    Number.isInteger(spec.ownerDeathFd) &&
    spec.ownerDeathFd >= 3
      ? spec.ownerDeathFd
      : null
  const shieldHandle = reports || ownerFd !== null ? await open('/dev/null', 'r') : null
  if (settling) {
    return
  }
  const extraStdio: ('ignore' | number)[] =
    shieldHandle === null
      ? []
      : Array.from({ length: Math.max(reports ? 1 : 0, (ownerFd ?? 2) - 2) }, (_, i) =>
          (i + 3 === 3 && reports) || i + 3 === ownerFd ? shieldHandle.fd : 'ignore'
        )

  let spawnedChild: SpawnedProvider
  try {
    spawnedChild = spawnProcess({
      program: providerCommand,
      args: providerArgs,
      cwd: spec.cwd,
      env: buildProviderEnv(spec),
      stdio: ['pipe', 'pipe', 'pipe', ...extraStdio],
      detached: true
    })
  } catch (error) {
    exitWithSpawnFailure(error, true)
    return
  }
  child = spawnedChild
  // Never await from here on: 'error' and 'exit' fire in the next turn and need their listeners.
  void shieldHandle?.close().catch(() => {})
  if (reports) {
    reportProviderPgid(spawnedChild)
  }

  const scheduleOwnerShutdown = (): void => {
    if (settling || ownerShutdownTimer) {
      return
    }
    ownerShutdownTimer = setTimeout(() => stopProviderGroup(null), spec.stdinEndGraceMs)
    ownerShutdownTimer.unref()
  }

  if (spec.lifetime !== 'one-shot') {
    process.stdin.once('end', scheduleOwnerShutdown)
    process.stdin.once('close', scheduleOwnerShutdown)
  }
  pipeProviderStreams(spawnedChild)

  const onOwnerGone = (): void => {
    if (settling) {
      return
    }
    closeOwnerWatch()
    if (child?.stdin) {
      process.stdin.unpipe(child.stdin)
      try {
        child.stdin.end()
      } catch {}
    }
    if (spec.lifetime === 'one-shot' || spec.closeRequest !== 'stdin-end') {
      stopProviderGroup(null)
      return
    }
    scheduleOwnerShutdown()
  }

  closeOwnerWatch = wireOwnerWatch(ownerFd, ownerGone, onOwnerGone)
  spawnedChild.once('error', (error) => {
    closeOwnerWatch()
    exitWithSpawnFailure(error, false)
  })
  spawnedChild.once('exit', (code, signal) => {
    providerExited = true
    if (settling) {
      return
    }
    settling = true
    closeOwnerWatch()
    if (ownerShutdownTimer) {
      clearTimeout(ownerShutdownTimer)
    }
    void reapOwnedProviderGroup(child?.pid).then(async (reaped) => {
      if (!reaped) {
        process.exit(1)
      }
      await drainProviderOutput(child)
      finishWithProviderOutcome(code, signal)
    })
  })
}
