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
import { JournalSqlWriterStallReport } from './journal-sql-writer-stall-report'
import { restoreJournalSqlFailure } from './journal-sql-failure'
import { prepareJournalSqlRequest } from './journal-sql-ready-batch'
import type { JournalWriterCommand } from './journal-writer-command'
import type { JournalWriterCommit } from './journal-writer-changes'
import type { JournalWriterEffect, JournalWriterEffectResult } from './journal-writer-effects'
import type { JournalSqlMaintenance, JournalSqlMaintenanceResult } from './journal-sql-maintenance'
import type { JournalSqlStoredRecords } from './journal-sql-database-read'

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
    {
      resolve: (response: JournalSqlResponse) => void
      reject: (error: Error) => void
      write: boolean
      postedAt: number
    }
  >()
  private nextId = 0
  private failure: Error | undefined
  private closing = false
  private didExit = false
  private recordInstallationRequired = false
  private legacyTabIds: readonly string[] = []
  private recordInstallation: Promise<JournalSqlStoredRecords> | undefined
  private closed: Promise<void> | undefined
  private readonly faultListeners = new Set<(error: Error) => void>()
  private readonly cutListeners = new Set<(id: string) => void>()
  private readonly stalls = new JournalSqlWriterStallReport()
  /** Every acknowledged request's round trip, for benchmarks. */
  onTiming: ((roundTripMs: number, timing: JournalSqlTiming | undefined) => void) | undefined

  fault(error: Error): void {
    this.fail(error)
  }

  get terminalFailure(): Error | undefined {
    return this.failure
  }

  observeFault(listener: (error: Error) => void): () => void {
    if (this.failure) {
      listener(this.failure)
      return () => {}
    }
    this.faultListeners.add(listener)
    return () => this.faultListeners.delete(listener)
  }

  observeSavedCutChanges(listener: (id: string) => void): () => void {
    this.cutListeners.add(listener)
    return () => this.cutListeners.delete(listener)
  }

  private savedCutChanged(id: string): void {
    for (const listener of this.cutListeners) {
      try {
        listener(id)
      } catch (error) {
        console.warn('observing a saved chat change failed', error)
      }
    }
  }

  constructor(
    filename: string,
    stateDirectory: string,
    workerPath = resolveWorkerThreadEntryPath(
      currentWorkerEntryLayout(__dirname),
      'journal-sql-worker-entry.js'
    )
  ) {
    this.worker = spawnWorkerThread(workerPath, {
      name: 'orca-journal-sql-writer',
      workerData: { filename, stateDirectory },
      execArgv: []
    })
    this.worker.on('message', (response: JournalSqlResponse) => this.receive(response))
    this.worker.on('error', (error) => this.fail(error))
    this.worker.on('messageerror', (error) => this.fail(error))
    this.worker.once('exit', (code) => {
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

  installRecords(legacyTabIds: readonly string[] = []): Promise<JournalSqlStoredRecords> {
    this.legacyTabIds = legacyTabIds
    this.recordInstallationRequired = true
    return this.finishRecordInstallation()
  }

  private finishRecordInstallation(): Promise<JournalSqlStoredRecords> {
    if (!this.recordInstallation) {
      const installing = this.request({
        type: 'maintenance',
        operation: { kind: 'records-install', legacyTabIds: this.legacyTabIds }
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
    if (response.commit.savedCutChanged || response.commit.forkInstalled) {
      this.savedCutChanged(command.target.sessionId)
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
    switch (operation.kind) {
      case 'import-finish':
        this.savedCutChanged(operation.header.sessionId)
        break
      case 'import-page':
        if (response.result === true) {
          this.savedCutChanged(operation.target.sessionId)
        }
        break
      case 'import-discard':
      case 'legacy-compare-settle':
      case 'legacy-copy-failed':
        this.savedCutChanged(operation.sessionId)
        break
    }
    return response.result
  }

  /** Lift a chat's writes already queued as bulk once it starts sending. */
  promote(sessionId: string): void {
    if (!this.failure && !this.didExit && !this.closing) {
      this.worker.postMessage({ id: 0, command: { type: 'promote', sessionId } })
    }
  }

  close(): Promise<void> {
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
      this.pending.set(id, {
        resolve,
        reject,
        write:
          command.type !== 'close' &&
          !(command.type === 'maintenance' && command.operation.kind === 'projection-state'),
        postedAt: performance.now()
      })
      try {
        this.worker.postMessage(prepareJournalSqlRequest(id, command))
      } catch (error) {
        this.pending.delete(id)
        reject(error)
      }
    })
  }

  private async finishClose(): Promise<void> {
    this.closing = true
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
    if (this.failure) {
      return
    }
    if (response.type === 'ready') {
      this.ready.resolve(response.readOnly)
      return
    }
    const pending = response.id === undefined ? undefined : this.pending.get(response.id)
    if (response.id !== undefined) {
      this.pending.delete(response.id)
    }
    if (pending && 'timing' in response) {
      const roundTripMs = performance.now() - pending.postedAt
      this.stalls.record(roundTripMs, response.timing)
      this.onTiming?.(roundTripMs, response.timing)
    }
    if (response.type === 'failed') {
      const cause = restoreJournalSqlFailure(response.error)
      pending?.reject(
        response.outcome === 'indeterminate'
          ? new JournalIndeterminateWriteError('journal commit outcome is unknown', { cause })
          : cause
      )
      if (response.fatal || response.id === undefined || response.outcome === 'indeterminate') {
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
        pending.write
          ? new JournalIndeterminateWriteError(
              'journal owner exited before write acknowledgement',
              { cause: error }
            )
          : error
      )
    }
    this.pending.clear()
    for (const listener of this.faultListeners) {
      try {
        listener(error)
      } catch (failure) {
        console.error('handling a failed journal writer failed', failure)
      }
    }
    this.faultListeners.clear()
  }
}
