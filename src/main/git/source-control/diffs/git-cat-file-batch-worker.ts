import type { ChildProcess } from 'node:child_process'
import { spawnNativeProcess } from '@orca/process-host/native-process-spawn'
import { recordSubprocessSpawn } from '../../../diagnostics/main-thread-churn-probe'
import type { ResolvedCommand } from '../../command-runner/host-routing/wsl-command-resolution'
import { nonInteractiveGitEnv } from '../../command-runner/git-environment/git-process-env'
import { killSpawnedCommandTree } from '../../command-runner/process-capture/spawned-command-tree-kill'
import {
  canSpawnOnWorkerThread,
  spawnProcessOnWorkerThread,
  type WorkerThreadChildProcess
} from '../../../worker-thread-child-process/worker-thread-child-process'
import { GitCatFileBatchParser, type BatchBlobOutcome } from './git-cat-file-batch-framing'

export type { BatchBlobOutcome }

type PendingEntry = {
  spec: string
  maxBytes: number
  signal?: AbortSignal
  onAbort?: () => void
  timeoutTimer?: ReturnType<typeof setTimeout>
  resolve: (outcome: BatchBlobOutcome) => void
}

const REQUEST_TIMEOUT_MS = 15_000
const IDLE_CLOSE_MS = 5_000
const GRACEFUL_EXIT_MS = 500

function isWorkerChild(
  child: ChildProcess | WorkerThreadChildProcess
): child is WorkerThreadChildProcess {
  return !('stderr' in child && 'connected' in child)
}

function spawnBatchChild(
  command: ResolvedCommand,
  env: NodeJS.ProcessEnv | undefined
): { child: ChildProcess | WorkerThreadChildProcess; ownedPosixGroup: boolean } {
  const childEnv = nonInteractiveGitEnv(env)
  const spawnStartedAt = performance.now()
  if (process.platform !== 'win32' && !command.wsl) {
    const child = spawnNativeProcess(
      command.binary,
      command.args,
      {
        cwd: command.cwd,
        env: childEnv,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        detached: true
      },
      undefined,
      recordSubprocessSpawn
    )
    return { child, ownedPosixGroup: true }
  }
  if (process.platform === 'win32' && canSpawnOnWorkerThread()) {
    const child = spawnProcessOnWorkerThread({
      program: command.binary,
      args: command.args,
      cwd: command.cwd,
      env: childEnv
    })
    recordSubprocessSpawn(command.binary, command.args, performance.now() - spawnStartedAt)
    return { child, ownedPosixGroup: false }
  }
  const child = spawnNativeProcess(
    command.binary,
    command.args,
    {
      cwd: command.cwd,
      env: childEnv,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    },
    undefined,
    recordSubprocessSpawn
  )
  return { child, ownedPosixGroup: false }
}

export class GitCatFileBatchWorker {
  private readonly child: ChildProcess | WorkerThreadChildProcess
  private readonly ownedPosixGroup: boolean
  private readonly queue: PendingEntry[] = []
  private readonly parser = new GitCatFileBatchParser()
  private active: PendingEntry | null = null
  private idleTimer: ReturnType<typeof setTimeout> | null = null
  private disposed = false
  private lastUsedAtMs = performance.now()
  readonly mutableStamp: string | null

  constructor(
    command: ResolvedCommand,
    env: NodeJS.ProcessEnv | undefined,
    mutableStamp: string | null,
    private readonly onEvict: () => void
  ) {
    this.mutableStamp = mutableStamp
    const spawned = spawnBatchChild(command, env)
    this.child = spawned.child
    this.ownedPosixGroup = spawned.ownedPosixGroup

    this.child.stdout?.on('data', (chunk: Buffer | string) => {
      this.onStdoutData(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    })
    // Drain stderr so the OS pipe buffer can never stall the worker.
    this.child.stderr?.on('data', () => {})
    this.child.stdin?.on('error', () => this.failAndDispose())
    this.child.on('error', () => this.failAndDispose())
    this.child.on('close', () => this.failAndDispose())
    this.armIdleTimer()
  }

  get isDisposed(): boolean {
    return this.disposed
  }

  get isIdle(): boolean {
    return !this.disposed && this.active === null && this.queue.length === 0
  }

  get lastUsedMs(): number {
    return this.lastUsedAtMs
  }

  request(spec: string, maxBytes: number, signal?: AbortSignal): Promise<BatchBlobOutcome> {
    if (this.disposed || signal?.aborted) {
      return Promise.resolve({ kind: 'fallback' })
    }
    this.lastUsedAtMs = performance.now()
    this.clearIdleTimer()
    return new Promise<BatchBlobOutcome>((resolve) => {
      const entry: PendingEntry = { spec, maxBytes, signal, resolve }
      if (signal) {
        const onAbort = (): void => this.handleEntryAbort(entry)
        entry.onAbort = onAbort
        signal.addEventListener('abort', onAbort, { once: true })
      }
      this.queue.push(entry)
      this.pumpNext()
    })
  }

  closeGracefully(): void {
    if (this.disposed) {
      return
    }
    this.disposed = true
    this.clearIdleTimer()
    this.onEvict()
    this.resolveAllFallback()
    try {
      this.child.stdin?.end()
    } catch {
      // Stdin may already be closed.
    }
    const grace = setTimeout(() => this.forceKill(), GRACEFUL_EXIT_MS)
    grace.unref?.()
    this.child.once('close', () => clearTimeout(grace))
  }

  forceKillSync(): void {
    if (!this.disposed) {
      this.disposed = true
      this.clearIdleTimer()
      this.onEvict()
      this.resolveAllFallback()
    }
    this.forceKill()
  }

  private pumpNext(): void {
    if (this.disposed || this.active !== null) {
      return
    }
    const next = this.queue.shift()
    if (!next) {
      this.armIdleTimer()
      return
    }
    if (next.signal?.aborted) {
      this.finishEntry(next, { kind: 'fallback' })
      this.pumpNext()
      return
    }
    this.active = next
    next.timeoutTimer = setTimeout(() => {
      if (this.active === next) {
        this.failAndDispose()
      }
    }, REQUEST_TIMEOUT_MS)
    next.timeoutTimer.unref?.()
    try {
      this.child.stdin?.write(`${next.spec}\n`)
    } catch {
      this.failAndDispose()
    }
  }

  private onStdoutData(chunk: Buffer): void {
    if (this.disposed || this.active === null) {
      return
    }
    this.parser.push(chunk)
    while (!this.disposed && this.active !== null) {
      const step = this.parser.step(this.active.maxBytes)
      if (step.kind === 'need-more') {
        return
      }
      if (step.kind === 'desync') {
        this.failAndDispose()
        return
      }
      const done = this.active
      this.active = null
      this.finishEntry(done, step.outcome)
      if (step.kind === 'too-large-abort') {
        this.failAndDispose()
        return
      }
      this.pumpNext()
    }
  }

  private handleEntryAbort(entry: PendingEntry): void {
    const idx = this.queue.indexOf(entry)
    if (idx !== -1) {
      this.queue.splice(idx, 1)
      this.finishEntry(entry, { kind: 'fallback' })
      return
    }
    if (this.active === entry) {
      this.failAndDispose()
    }
  }

  private finishEntry(entry: PendingEntry, outcome: BatchBlobOutcome): void {
    if (entry.timeoutTimer) {
      clearTimeout(entry.timeoutTimer)
      entry.timeoutTimer = undefined
    }
    if (entry.signal && entry.onAbort) {
      entry.signal.removeEventListener('abort', entry.onAbort)
      entry.onAbort = undefined
    }
    entry.resolve(outcome)
  }

  private resolveAllFallback(): void {
    if (this.active) {
      const done = this.active
      this.active = null
      this.finishEntry(done, { kind: 'fallback' })
    }
    while (this.queue.length > 0) {
      const entry = this.queue.shift()
      if (entry) {
        this.finishEntry(entry, { kind: 'fallback' })
      }
    }
    this.parser.reset()
  }

  private failAndDispose(): void {
    if (this.disposed) {
      return
    }
    this.disposed = true
    this.clearIdleTimer()
    this.onEvict()
    this.resolveAllFallback()
    this.forceKill()
  }

  private forceKill(): void {
    if (this.ownedPosixGroup && typeof this.child.pid === 'number' && this.child.pid > 0) {
      try {
        process.kill(-this.child.pid, 'SIGKILL')
        return
      } catch {
        // Already exited.
      }
    }
    if (isWorkerChild(this.child)) {
      this.child.kill('SIGKILL')
      return
    }
    killSpawnedCommandTree(this.child)
  }

  private armIdleTimer(): void {
    this.clearIdleTimer()
    if (this.disposed) {
      return
    }
    this.idleTimer = setTimeout(() => {
      if (this.isIdle) {
        this.closeGracefully()
      }
    }, IDLE_CLOSE_MS)
    this.idleTimer.unref?.()
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer)
      this.idleTimer = null
    }
  }
}
