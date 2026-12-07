import type { Worker } from 'node:worker_threads'
import { spawnWorkerThread } from '../../worker-threads/worker-thread-spawn'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../../worker-threads/worker-thread-entry-path'
import type {
  JournalSqlRequest,
  JournalSqlResponse,
  JournalSqlTiming
} from './journal-sql-protocol'
import {
  JournalSqlWriterStallReport,
  type JournalSqlPostedWrite
} from './journal-sql-writer-stall-report'
import { createJournalSqlWriteVolumeReport } from './journal-sql-write-volume-report'
import { restoreJournalSqlFailure } from './journal-sql-failure'
import { prepareJournalSqlRequest } from './journal-sql-ready-batch'
import type { JournalWriterCommand } from './journal-writer-command'
import type { JournalWriterCommit } from './journal-writer-changes'
import type { JournalWriterEffect, JournalWriterEffectResult } from './journal-writer-effects'
import type { JournalSqlMaintenance, JournalSqlMaintenanceResult } from './journal-sql-maintenance'
import type { JournalSqlStoredRecords } from './journal-sql-database-read'
import {
  journalStoredOutputWritesForLaunch,
  watchJournalStoredOutputRollout
} from './journal-stored-output-rollout'
import {
  journalTextTailWritesForLaunch,
  watchJournalTextTailRollout
} from './journal-text-tail-rollout'
import { loadJournalRolloutConfig } from './journal-rollout-flag'
import { setJournalTextTailWrites } from './journal-text-tail-writes'

export class JournalIndeterminateWriteError extends Error {
  override readonly name = 'JournalIndeterminateWriteError'
}

/** A lost acknowledgement never authorizes replay; close waits for the owned worker's observed exit. */
export class JournalSqlOwner {
  private readonly worker: Worker
  private readonly ready = Promise.withResolvers<boolean>()
  private readonly exited = Promise.withResolvers<void>()
  private readonly pending = new Map<
    number,
    JournalSqlPostedWrite & {
      resolve: (response: JournalSqlResponse) => void
      reject: (error: Error) => void
    }
  >()
  private nextId = 0
  private failure: Error | undefined
  private closing = false
  private didExit = false
  private recordInstallationRequired = false
  private recordInstallation: Promise<JournalSqlStoredRecords> | undefined
  private closed: Promise<void> | undefined
  private readonly stopRolloutWatch: () => void
  private readonly stopTextTailRolloutWatch: () => void
  onFault: (error: Error) => void = () => {}
  /** Each mid-run change of compressed tool-output writes, after the writer has it. */
  onStoredOutputWrites: (enabled: boolean) => void = () => {}
  private readonly stalls = new JournalSqlWriterStallReport(this.pending)
  private readonly writeVolume = createJournalSqlWriteVolumeReport()
  /** Every acknowledged request's round trip, for benchmarks. */
  onTiming: ((roundTripMs: number, timing: JournalSqlTiming | undefined) => void) | undefined

  fault(error: Error): void {
    this.fail(error)
  }

  /** After the saved kill switch loads, so it applies from the launch's first write. */
  static async start(
    filename: string,
    stateDirectory: string,
    workerPath?: string
  ): Promise<JournalSqlOwner> {
    await loadJournalRolloutConfig()
    return new JournalSqlOwner(filename, stateDirectory, workerPath)
  }

  constructor(
    filename: string,
    stateDirectory: string,
    workerPath = resolveWorkerThreadEntryPath(
      currentWorkerEntryLayout(__dirname),
      'journal-sql-worker-entry.js'
    )
  ) {
    const storedOutputWrites = journalStoredOutputWritesForLaunch()
    const textTailWrites = journalTextTailWritesForLaunch()
    const measureWriteVolume = this.writeVolume !== undefined
    setJournalTextTailWrites(textTailWrites)
    this.worker = spawnWorkerThread(workerPath, {
      name: 'orca-journal-sql-writer',
      workerData: {
        filename,
        stateDirectory,
        storedOutputWrites,
        textTailWrites,
        measureWriteVolume
      },
      execArgv: []
    })
    // A kill switch received mid-run stops compressed writes from the writer's next row.
    this.stopRolloutWatch = watchJournalStoredOutputRollout(storedOutputWrites, (enabled) => {
      if (!this.failure && !this.didExit && !this.closing) {
        this.worker.postMessage({ id: 0, command: { type: 'stored-output-writes', enabled } })
      }
      this.onStoredOutputWrites(enabled)
    })
    this.stopTextTailRolloutWatch = watchJournalTextTailRollout(textTailWrites, (enabled) => {
      setJournalTextTailWrites(enabled)
      if (!this.failure && !this.didExit && !this.closing) {
        this.worker.postMessage({ id: 0, command: { type: 'text-tail-writes', enabled } })
      }
    })
    this.worker.on('message', (response: JournalSqlResponse) => this.receive(response))
    this.worker.on('error', (error) => this.fail(error))
    this.worker.once('exit', (code) => {
      this.stopRolloutWatch()
      this.stopTextTailRolloutWatch()
      this.writeVolume?.flush()
      this.didExit = true
      this.exited.resolve()
      if (!this.closing || this.pending.size > 0) {
        this.fail(new Error(`journal SQL owner exited (${code})`))
      }
    })
  }

  opened(): Promise<boolean> {
    return this.ready.promise
  }

  get recordsPending(): boolean {
    return this.recordInstallationRequired
  }

  installRecords(): Promise<JournalSqlStoredRecords> {
    this.recordInstallationRequired = true
    return this.finishRecordInstallation()
  }

  private finishRecordInstallation(): Promise<JournalSqlStoredRecords> {
    if (!this.recordInstallation) {
      const installing = this.request({
        type: 'maintenance',
        operation: { kind: 'records-install' }
      })
        .then((response) => {
          if (
            response.type !== 'maintenance' ||
            !response.result ||
            typeof response.result !== 'object' ||
            !('kind' in response.result) ||
            response.result.kind !== 'records'
          ) {
            throw new Error('journal writer returned no installed records')
          }
          this.recordInstallationRequired = false
          return response.result.records
        })
        .finally(() => {
          this.recordInstallation = undefined
        })
      this.recordInstallation = installing
    }
    return this.recordInstallation
  }

  async write(command: JournalWriterCommand): Promise<JournalWriterCommit> {
    const response = await this.request({ type: 'write', command })
    if (response.type !== 'committed') {
      throw new Error('journal writer returned no commit')
    }
    return response.commit
  }

  async effects(effects: readonly JournalWriterEffect[]): Promise<JournalWriterEffectResult[]> {
    const response = await this.request({ type: 'effects', effects })
    if (response.type !== 'effects') {
      throw new Error('journal writer returned no effects')
    }
    return response.results
  }

  async maintain(operation: JournalSqlMaintenance): Promise<JournalSqlMaintenanceResult> {
    const response = await this.request({ type: 'maintenance', operation })
    if (response.type !== 'maintenance') {
      throw new Error('journal writer returned no maintenance result')
    }
    return response.result
  }

  /** Lift a chat's writes already queued as bulk once it starts sending. */
  promote(sessionId: string): void {
    if (!this.failure && !this.didExit && !this.closing) {
      this.worker.postMessage({ id: 0, command: { type: 'promote', sessionId } })
    }
  }

  /** Admit deferred index builds once the host reaches its serving milestone. */
  startDeferredIndexes(): void {
    if (!this.failure && !this.didExit && !this.closing) {
      this.worker.postMessage({ id: 0, command: { type: 'start-deferred-indexes' } })
    }
  }

  close(): Promise<void> {
    this.stopRolloutWatch()
    this.stopTextTailRolloutWatch()
    this.closed ??= this.finishClose().catch((error: unknown) => {
      this.closed = undefined
      throw error
    })
    return this.closed
  }

  private async request(command: JournalSqlRequest['command']): Promise<JournalSqlResponse> {
    // A failed startup write preserves readers; every later writer request retries its prerequisite.
    if (
      this.recordInstallationRequired &&
      command.type !== 'close' &&
      !(command.type === 'maintenance' && command.operation.kind === 'records-install')
    ) {
      await this.finishRecordInstallation()
    }
    if (this.closing && command.type !== 'close') {
      throw new Error('journal SQL owner is closing')
    }
    if (this.failure || this.didExit) {
      throw this.failure ?? new Error('journal SQL owner exited')
    }
    const id = ++this.nextId
    return new Promise((resolve, reject) => {
      const postedAt = performance.now()
      const pending = { resolve, reject, postedAt, op: this.stalls.posted(command, postedAt) }
      this.pending.set(id, pending)
      try {
        this.worker.postMessage(prepareJournalSqlRequest(id, command))
      } catch (error) {
        this.pending.delete(id)
        this.stalls.settled(pending)
        reject(error)
      }
    })
  }

  private async finishClose(): Promise<void> {
    this.closing = true
    this.stalls.stopWatching()
    this.writeVolume?.flush()
    if (this.failure && !this.didExit) {
      try {
        await this.worker.terminate()
      } finally {
        await this.exited.promise
      }
    } else if (!this.didExit) {
      try {
        await this.request({ type: 'close' })
      } catch (error) {
        this.fault(error instanceof Error ? error : new Error(String(error)))
        try {
          await this.worker.terminate()
        } finally {
          await this.exited.promise
        }
        throw error
      }
    }
    await this.exited.promise
  }

  private receive(response: JournalSqlResponse): void {
    if (response.type === 'ready') {
      this.ready.resolve(response.readOnly)
      return
    }
    const pending = response.id === undefined ? undefined : this.pending.get(response.id)
    if (response.id !== undefined) {
      this.pending.delete(response.id)
    }
    this.stalls.settled(pending)
    if (pending && 'timing' in response) {
      const roundTripMs = performance.now() - pending.postedAt
      this.stalls.record(roundTripMs, response.timing)
      this.writeVolume?.record(response.timing?.op, response.writeVolume)
      this.onTiming?.(roundTripMs, response.timing)
    }
    if (response.type === 'failed') {
      const cause = restoreJournalSqlFailure(response.error)
      pending?.reject(
        response.outcome === 'indeterminate'
          ? new JournalIndeterminateWriteError('journal commit outcome is unknown', { cause })
          : cause
      )
      if (response.fatal || response.id === undefined) {
        this.fail(cause)
      }
      return
    }
    pending?.resolve(response)
  }

  private fail(error: Error): void {
    if (this.failure) {
      return
    }
    this.failure = error
    this.ready.reject(error)
    for (const pending of this.pending.values()) {
      pending.reject(
        pending.op !== undefined
          ? new JournalIndeterminateWriteError(
              'journal owner exited before write acknowledgement',
              { cause: error }
            )
          : error
      )
    }
    this.pending.clear()
    this.stalls.stopWatching()
    this.onFault(error)
  }
}
