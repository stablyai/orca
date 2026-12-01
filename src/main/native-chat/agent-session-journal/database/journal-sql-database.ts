import { JournalSqlForkCopy } from '../journal-sql-fork-copy'
import type { JournalForkPreparationInput } from '../journal-fork-preparation'
import type { AgentSessionJournalIdentity } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import { agentSessionTabTableFromStored } from '../../../runtime/agent-session/records/agent-session-tab-table'
import type { AgentSessionStoreState } from '../../../runtime/agent-session/records/agent-session-store-state'
import { JournalSqlOwner } from '../journal-sql-owner'
import { JournalSqlReaderPool } from '../journal-sql-reader-pool'
import { JournalSqlConversions } from '../journal-sql-conversions'
import { JournalSqlActivity, JournalSqlSendingChats } from '../journal-sql-activity'
import { createJournalSqlMaintenance } from '../journal-sql-maintenance-owner'
import type { JournalSqlBackgroundMaintenance } from '../journal-sql-background-maintenance'
import type { JournalOpenRecovery, JournalWriterCommand } from '../journal-writer-command'
import type { JournalWriterCommit } from '../journal-writer-changes'
import type { JournalWriterEffect, JournalWriterEffectResult } from '../journal-writer-effects'
import type { CommandReceiptScope } from '../writing/command-receipt-schema'
import { AgentSessionJournalError } from '../writing/journal-write-guards'
import { assertJournalChatReadable } from '../replay/journal-open-failure'
import { journalDatabasePath, journalDomainDatabasePath } from './journal-host-database'
import type { JournalSqlStoredRecords } from '../journal-sql-database-read'
import type { JournalVacuumCompactionResult } from './journal-domain-vacuum-compaction'
import {
  runQuiescedJournalVacuumCompaction,
  runShutdownJournalVacuumCompaction
} from '../journal-vacuum-compaction-pass'
import { openJournalSqlSession } from './journal-sql-session-open'

/** The runtime owns workers, never a writable connection or a retained chat projection. */
type JournalSqlDatabaseOptions = {
  readerPath?: string
  onMaintenanceError: (error: unknown, sessionId?: string) => void
  /** Each periodic maintenance pass, for owners that recover their own work on it. */
  onMaintenanceTick?: () => void
  /** Uninterrupted idle dwell before running one-time DB compaction (defaults to 45 s). */
  vacuumIdleQuiesceMs?: number
}

export class JournalSqlDatabase {
  readonly readers: JournalSqlReaderPool
  readonly conversions: JournalSqlConversions
  private readonly activity = new JournalSqlActivity()
  private readonly maintenance: JournalSqlBackgroundMaintenance
  private readonly sessions = new Map<string, Promise<unknown>>()
  private readonly onMaintenanceError: (error: unknown, sessionId?: string) => void
  readonly sending = new JournalSqlSendingChats((sessionId) => this.writer.promote(sessionId))
  private compacting = false
  private closing: Promise<void> | undefined
  private closed = false

  private constructor(
    private readonly writer: JournalSqlOwner,
    readonly stateDirectory: string,
    readonly readOnly: boolean,
    options: JournalSqlDatabaseOptions
  ) {
    this.onMaintenanceError = options.onMaintenanceError
    this.readers = new JournalSqlReaderPool(
      journalDomainDatabasePath(stateDirectory),
      journalDatabasePath(stateDirectory),
      options.readerPath,
      (cache) => {
        if (!this.readOnly && !this.closed && !this.activity.isSessionActive(cache.sessionId)) {
          void this.writer.maintain({ kind: 'outline-cache', cache }).catch((error: unknown) => {
            if (!this.closed) {
              options.onMaintenanceError(error, cache.sessionId)
            }
          })
        }
      },
      () => assertJournalChatReadable(this.readOnly)
    )
    this.conversions = new JournalSqlConversions(writer, this.readers, this.activity.waitForIdle)
    this.maintenance = createJournalSqlMaintenance(
      writer,
      this.readers,
      this.conversions,
      this.activity,
      {
        ...options,
        idleQuiesceMs: options.vacuumIdleQuiesceMs,
        runVacuumCompaction: (compactionOptions) => this.runVacuumCompaction(compactionOptions)
      },
      this.readOnly ? null : stateDirectory
    )
  }

  static async open(
    stateDirectory: string,
    options: JournalSqlDatabaseOptions & { writerPath?: string }
  ): Promise<JournalSqlDatabase> {
    const filename = journalDomainDatabasePath(stateDirectory)
    const writer = await JournalSqlOwner.start(filename, stateDirectory, options.writerPath)
    try {
      return new JournalSqlDatabase(writer, stateDirectory, await writer.opened(), options)
    } catch (error) {
      await writer.close()
      throw error
    }
  }

  get isClosed(): boolean {
    return this.closed
  }

  set onFault(listener: (error: Error) => void) {
    this.writer.onFault = listener
  }

  /** An invalid acknowledged result cannot become a stale base for another write. */
  fault(error: Error): void {
    this.writer.fault(error)
  }

  /** The installed record-store slot owns maintenance, including before chat-host construction. */
  startMaintenance(): Promise<void> {
    return this.readOnly || this.closed ? Promise.resolve() : this.maintenance.start()
  }

  stopMaintenance(): void {
    this.maintenance.stop()
  }

  holdActivity(): () => void {
    return this.activity.hold()
  }

  setSessionActive(sessionId: string, active: boolean): void {
    this.activity.setSessionActive(sessionId, active)
  }

  requestSweep(): void {
    if (!this.readOnly && !this.closed) {
      void this.maintenance.requestSweep()
    }
  }

  /** Source attachment custody starts before the WAL snapshot and ends with disposable preparation. */
  async prepareForkCopy(
    input: JournalForkPreparationInput,
    signal?: AbortSignal
  ): Promise<JournalSqlForkCopy> {
    this.assertOpen()
    const held = await this.writer.maintain({
      kind: 'fork-source-hold',
      sessionId: input.source.sessionId
    })
    if (!held || typeof held !== 'object' || !('token' in held)) {
      throw new Error('fork source has no attachment custody')
    }
    return JournalSqlForkCopy.capture(
      this.readers,
      input,
      async () => {
        await this.writer.maintain({ kind: 'fork-source-release', token: held.token })
        this.requestSweep()
      },
      () => this.requestSweep(),
      signal
    )
  }

  async loadRecords(): Promise<AgentSessionStoreState> {
    return this.observeRecords(this.readOnly)
  }

  /** One installation transaction owns both invalidation and the rows exposed to this host. */
  async installRecords(): Promise<AgentSessionStoreState> {
    this.assertOpen()
    if (this.readOnly) {
      return this.observeRecords(true)
    }
    try {
      return this.restoreRecordTabs(await this.writer.installRecords())
    } catch {
      // Saved chats remain readable; the writer retries installation before admitting any mutation.
      return this.observeRecords(true)
    }
  }

  private async observeRecords(unreconciled: boolean): Promise<AgentSessionStoreState> {
    this.assertOpen()
    const result = await this.readers.database({
      kind: 'records',
      ...(unreconciled ? { unreconciled: true } : {})
    })
    if (result.kind !== 'records') {
      throw new Error('journal reader returned no records')
    }
    return this.restoreRecordTabs(result.records)
  }

  private restoreRecordTabs(stored: JournalSqlStoredRecords): AgentSessionStoreState {
    const { backgroundSessions, sessionTabs, ...records } = stored
    return {
      ...records,
      sessionTabs: sessionTabs && agentSessionTabTableFromStored(sessionTabs, backgroundSessions)
    }
  }

  async readCommandReceipt(
    scope: CommandReceiptScope,
    operationId: string,
    options?: { signal?: AbortSignal }
  ) {
    this.assertOpen()
    const result = await this.readers.database({ kind: 'receipt', scope, operationId }, options)
    if (result.kind !== 'receipt') {
      throw new Error('journal reader returned no receipt')
    }
    return result.receipt
  }

  async sessionEpoch(sessionId: string): Promise<string | null> {
    this.assertOpen()
    const result = await this.readers.database({ kind: 'epoch', sessionId })
    if (result.kind !== 'epoch') {
      throw new Error('journal reader returned no epoch')
    }
    return result.epoch
  }

  /** In the chat's lane: a fork install moves the physical epoch that later opens must target. */
  rememberSessionEpoch(sessionId: string, epoch: string): void {
    this.conversions.rememberReady(sessionId, epoch)
  }

  ensureSessionEpoch(sessionId: string): Promise<string | null> {
    return this.readOnly
      ? Promise.resolve(null)
      : this.serialize(sessionId, () => this.conversions.ensure(sessionId))
  }

  openSession(
    identity: AgentSessionJournalIdentity,
    savedAt = Date.now(),
    recover?: JournalOpenRecovery
  ) {
    return this.serialize(identity.sessionId, () =>
      openJournalSqlSession(
        {
          readOnly: this.readOnly,
          writer: this.writer,
          readers: this.readers,
          conversions: this.conversions
        },
        identity,
        savedAt,
        recover
      )
    )
  }

  /** In the chat's lane after any conversion. Its epoch stays remembered as ready, so a conversion
   *  page listed before the deletion returns it instead of importing the original again. */
  forgetChat(sessionId: string, forget: () => Promise<boolean>): Promise<boolean> {
    return this.serialize(sessionId, () => this.conversions.ensure(sessionId).then(forget))
  }

  write(command: JournalWriterCommand): Promise<JournalWriterCommit> {
    return this.serialize(command.target.sessionId, () => this.writer.write(command))
  }

  effects(effects: readonly JournalWriterEffect[]): Promise<JournalWriterEffectResult[]> {
    this.assertOpen()
    const release = this.activity.hold()
    return this.writer.effects(effects).finally(release)
  }

  /** Planning and ordered reads share the chat's lane; ordinary readers see the last COMMIT. */
  serialize<T>(
    sessionId: string,
    run: (writer: Pick<JournalSqlOwner, 'write' | 'effects' | 'maintain'>) => T | Promise<T>
  ): Promise<T> {
    this.assertOpen()
    const release = this.activity.hold()
    const result = (this.sessions.get(sessionId) ?? Promise.resolve()).then(() => run(this.writer))
    const settled = result
      .catch(() => {})
      .finally(() => {
        release()
        if (this.sessions.get(sessionId) === settled) {
          this.sessions.delete(sessionId)
        }
      })
    this.sessions.set(sessionId, settled)
    return result
  }

  async runVacuumCompaction(
    options: { allowTrailingNewRows?: boolean; minCursorRowId?: number; now?: number } = {}
  ): Promise<JournalVacuumCompactionResult> {
    if (this.compacting) {
      return { status: 'busy', reason: 'closed-or-compacting' }
    }
    this.compacting = true
    try {
      const host = {
        readOnly: this.readOnly,
        isClosed: () => this.closed,
        isActive: () => this.activity.isActive,
        drainSessions: () => Promise.allSettled(this.sessions.values()).then(() => {}),
        hasSessions: () => this.sessions.size > 0,
        suspendReaders: () => this.readers.suspendForSwap(),
        compactVacuum: (opts?: Parameters<JournalSqlOwner['compactVacuum']>[0]) =>
          this.writer.compactVacuum(opts)
      }
      return await runQuiescedJournalVacuumCompaction(host, options)
    } finally {
      this.compacting = false
    }
  }

  close(): Promise<void> {
    this.closing ??= this.finishClose().catch((error: unknown) => {
      this.closing = undefined
      throw error
    })
    return this.closing
  }

  private assertOpen(): void {
    if (this.closed) {
      throw new AgentSessionJournalError('journal_closed', 'the chat journal database is closed')
    }
  }

  private async finishClose(): Promise<void> {
    this.closed = true
    this.maintenance.stop()
    await Promise.allSettled(this.sessions.values())
    await this.conversions.close()
    await this.maintenance.settled()
    await this.readers.close()
    if (!this.readOnly) {
      await runShutdownJournalVacuumCompaction(
        this.maintenance.vacuumCompaction,
        (opts) => this.writer.compactVacuum(opts),
        (error) => this.onMaintenanceError(error)
      )
    }
    await this.writer.close()
  }
}
