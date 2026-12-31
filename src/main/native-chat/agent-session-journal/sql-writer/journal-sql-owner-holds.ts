import type { Worker } from 'node:worker_threads'
import type { JournalSqlWorkerHandle } from './journal-sql-owner-worker'
import type { JournalSqlRequest, JournalSqlResponse } from './journal-sql-protocol'

// Cover bursty turns without holding the writer isolate and its SQLite cache open while idle.
export const JOURNAL_SQL_WRITER_IDLE_STOP_MS = 20_000

export type JournalSqlOwnerOptions = {
  /** Override idle-stop TTL in ms; <= 0 disables idle-stop. */
  idleStopMs?: number
}

/** Tracks worker-owned in-memory state (fork stages, source holds, legacy custody passes) that must not be dropped by idle-stop. */
export class JournalSqlOwnerHolds {
  private readonly forkTokens = new Set<string>()
  private legacyCustodyActive = false

  get active(): boolean {
    return this.forkTokens.size > 0 || this.legacyCustodyActive
  }

  reset(): void {
    this.forkTokens.clear()
    this.legacyCustodyActive = false
  }

  recordCompletion(command: JournalSqlRequest['command'], response: JournalSqlResponse): void {
    if (command.type === 'maintenance' && response.type === 'maintenance') {
      const { operation } = command
      if (operation.kind === 'fork-source-hold' || operation.kind === 'fork-stage-begin') {
        const result = response.result
        if (
          result &&
          typeof result === 'object' &&
          'token' in result &&
          typeof result.token === 'string'
        ) {
          this.forkTokens.add(result.token)
        }
        return
      }
      if (operation.kind === 'fork-source-release' || operation.kind === 'fork-abort') {
        this.forkTokens.delete(operation.token)
      }
      return
    }
    if (command.type === 'write' && response.type === 'committed' && command.command.forkInstall) {
      this.forkTokens.delete(command.command.forkInstall.token)
      return
    }
    if (command.type === 'effects' && response.type === 'effects') {
      for (const [index, effect] of command.effects.entries()) {
        if (effect.kind !== 'sweep') {
          continue
        }
        if (effect.operation.kind === 'legacy-custody-gate' && response.results[index] === true) {
          this.legacyCustodyActive = true
        } else if (effect.operation.kind === 'legacy-custody-end') {
          this.legacyCustodyActive = false
        }
      }
    }
  }
}

export function needsRecordInstallationBefore(command: JournalSqlRequest['command']): boolean {
  return (
    command.type !== 'close' &&
    !(command.type === 'maintenance' && command.operation.kind === 'records-install')
  )
}

export function isJournalSqlMutatingCommand(command: JournalSqlRequest['command']): boolean {
  if (command.type === 'write' || command.type === 'effects') {
    return true
  }
  if (command.type !== 'maintenance') {
    return false
  }
  const { kind } = command.operation
  return (
    kind !== 'compaction-state' &&
    kind !== 'page-reclaim' &&
    kind !== 'projection-state' &&
    kind !== 'legacy-retirement-state'
  )
}

export type IdleStopHost = {
  canStop: () => boolean
  isBusy: () => boolean
  currentWorker: () => JournalSqlWorkerHandle | undefined
  sendClose: (worker: Worker) => Promise<unknown>
  onCloseError: (worker: Worker, exited: Promise<void>, error: unknown) => Promise<void>
}

/** Coordinates the idle-stop timer and serialized graceful shutdown of an idle writer worker. */
export class JournalSqlOwnerIdleController {
  private timer: ReturnType<typeof setTimeout> | undefined
  private stopping: Promise<void> | undefined
  private stoppingWorker: Worker | undefined

  constructor(
    private readonly idleStopMs: number,
    private readonly host: IdleStopHost
  ) {}

  get inFlight(): Promise<void> | undefined {
    return this.stopping
  }

  isStoppingWorker(worker: Worker): boolean {
    return this.stoppingWorker === worker
  }

  consumeStoppingWorker(worker: Worker): boolean {
    if (this.stoppingWorker === worker) {
      this.stoppingWorker = undefined
      return true
    }
    return false
  }

  /** A writer that failed to reopen was given no request, so the next one can start another. */
  releaseFailedReopen(handle: JournalSqlWorkerHandle, cause: Error): void {
    this.clear()
    this.stoppingWorker = handle.worker
    const retiring = handle.exited.promise.then(() => {
      if (this.stopping === retiring) {
        this.stopping = undefined
      }
    })
    this.stopping = retiring
    handle.ready.reject(cause)
  }

  clear(): void {
    if (this.timer !== undefined) {
      clearTimeout(this.timer)
      this.timer = undefined
    }
  }

  schedule(): void {
    this.clear()
    if (this.idleStopMs <= 0 || this.stopping !== undefined || !this.host.canStop()) {
      return
    }
    this.timer = setTimeout(() => {
      this.timer = undefined
      this.start()
    }, this.idleStopMs)
    this.timer.unref?.()
  }

  /** Retire a writer whose handle cannot write, bypassing idle-only guards like record installation. */
  retire(): boolean {
    this.clear()
    return this.stopping === undefined && this.stopCurrentWorker()
  }

  private start(): void {
    if (this.idleStopMs <= 0 || this.stopping !== undefined || !this.host.canStop()) {
      return
    }
    // A turn or maintenance pass can outlive its last SQL request.
    if (this.host.isBusy()) {
      this.schedule()
      return
    }
    this.stopCurrentWorker()
  }

  private stopCurrentWorker(): boolean {
    const target = this.host.currentWorker()
    if (!target) {
      return false
    }
    const { worker } = target
    const exited = target.exited.promise
    this.stoppingWorker = worker
    const run = (async () => {
      try {
        await this.host.sendClose(worker)
        await exited
      } catch (error) {
        if (this.stoppingWorker === worker) {
          this.stoppingWorker = undefined
        }
        await this.host.onCloseError(worker, exited, error)
      }
    })().finally(() => {
      if (this.stopping === run) {
        this.stopping = undefined
      }
    })
    this.stopping = run
    return true
  }
}
