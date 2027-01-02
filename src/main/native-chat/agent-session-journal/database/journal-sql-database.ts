import type { ReceivedChat } from '../forks/chat-move-file-check'
import { JournalSqlForkCopy } from '../forks/journal-sql-fork-copy'
import type { JournalForkPreparationInput } from '../forks/journal-fork-preparation'
import { randomUUID } from 'node:crypto'
import type { AgentSessionJournalIdentity } from '#shared/agent-session/journal/agent-session-journal-identity'
import type { LoadedAgentSessionStoreState } from '../../../runtime/agent-session/records/agent-session-store-state'
import { JournalSqlOwner } from '../journal-sql-owner'
import { JournalSqlReaderPool } from '../journal-sql-reader-pool'
import { JournalSqlConversions } from '../conversion/journal-sql-conversions'
import { JournalSqlActivity, JournalSqlSendingChats } from '../maintenance/journal-sql-activity'
import { createJournalSqlMaintenance } from '../maintenance/journal-sql-maintenance-owner'
import type { JournalSqlBackgroundMaintenance } from '../maintenance/journal-sql-background-maintenance'
import type { JournalOpenRecovery, JournalWriterCommand } from '../writing/journal-writer-command'
import type { JournalWriterCommit } from '../writing/journal-writer-changes'
import type { JournalWriterEffect, JournalWriterEffectResult } from '../journal-writer-effects'
import type { CommandReceiptScope } from '../writing/command-receipt-schema'
import { AgentSessionJournalError } from '../writing/journal-write-guards'
import { assertJournalChatReadable } from '../replay/journal-open-failure'
import { journalDatabasePath, journalDomainDatabasePath } from './journal-host-database'
import { agentSessionTabTableFromStored } from '../../../runtime/agent-session/records/agent-session-tab-table'
import type { JournalSqlStoredRecords } from '../chat-reads/journal-sql-database-read'
import {
  JournalRunOnlyChatsCache,
  journalRunOnlyInvalidationTarget
} from '../chat-reads/journal-run-only-chats-cache'
import type { JournalRunOnlyChat } from '../chat-reads/journal-sql-run-only-chats'

type InstalledRecords = LoadedAgentSessionStoreState &
  Pick<JournalSqlStoredRecords, 'deletedChats' | 'hasSavedChats'>

/** The runtime owns workers, never a writable connection or a retained chat projection. */
type JournalSqlDatabaseOptions = {
  readerPath?: string
  onMaintenanceError: (error: unknown, sessionId?: string) => void
  /** Each periodic maintenance pass, for owners that recover their own work on it. */
  onMaintenanceTick?: () => void
}

export class JournalSqlDatabase {
  readonly readers: JournalSqlReaderPool
  readonly conversions: JournalSqlConversions
  private readonly activity = new JournalSqlActivity()
  isSessionActive = (sessionId: string): boolean => this.activity.isSessionActive(sessionId)
  private readonly maintenance: JournalSqlBackgroundMaintenance
  private readonly sessions = new Map<string, Promise<unknown>>()
  private readonly runOnlyChats = new JournalRunOnlyChatsCache()
  readonly sending = new JournalSqlSendingChats((sessionId) => this.writer.promote(sessionId))
  private closing: Promise<void> | undefined
  private closed = false

  private constructor(
    private readonly writer: JournalSqlOwner,
    readonly stateDirectory: string,
    readonly readOnly: boolean,
    options: JournalSqlDatabaseOptions
  ) {
    this.readers = new JournalSqlReaderPool(
      journalDomainDatabasePath(stateDirectory),
      journalDatabasePath(stateDirectory),
      options.readerPath,
      (cache) => {
        if (!this.readOnly && !this.closed) {
          void this.writer.maintain({ kind: 'outline-cache', cache }).catch((error: unknown) => {
            if (!this.closed) {
              options.onMaintenanceError(error, cache.sessionId)
            }
          })
        }
      },
      () => assertJournalChatReadable(this.readOnly),
      (sessionId, signal) => this.maintenance.completePromptEligibility(sessionId, signal)
    )
    this.conversions = new JournalSqlConversions(writer, this.readers, this.activity.waitForIdle)
    this.maintenance = createJournalSqlMaintenance(
      writer,
      this.readers,
      this.conversions,
      this.activity,
      options,
      this.readOnly ? null : stateDirectory
    )
    writer.isBusy = () => this.activity.active || this.sending.active || this.maintenance.active
    writer.onMutationSettled = (command) => {
      const target = command === null ? null : journalRunOnlyInvalidationTarget(command)
      if (target !== undefined) {
        this.runOnlyChats.invalidate(target)
      }
    }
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
  fault = (error: Error): void => this.writer.fault(error)

  /** The installed record-store slot owns maintenance, including before chat-host construction. */
  startMaintenance(): Promise<void> {
    return this.readOnly || this.closed ? Promise.resolve() : this.maintenance.start()
  }

  stopMaintenance = (): void => this.maintenance.stop()

  holdActivity = (): (() => void) => this.activity.hold()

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

  checkReceivedChat = (chat: ReceivedChat): Promise<void> => this.readers.checkReceivedChat(chat)

  loadRecords = (): Promise<LoadedAgentSessionStoreState> => this.observeRecords(this.readOnly)

  /** One installation transaction owns both invalidation and the rows exposed to this host. */
  async installRecords(): Promise<InstalledRecords> {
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

  private async observeRecords(unreconciled: boolean): Promise<LoadedAgentSessionStoreState> {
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

  private restoreRecordTabs({
    backgroundSessions,
    sessionTabs,
    ...records
  }: JournalSqlStoredRecords): InstalledRecords {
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

  async sessionEpoch(
    sessionId: string,
    options?: { signal?: AbortSignal }
  ): Promise<string | null> {
    this.assertOpen()
    const result = await this.readers.database({ kind: 'epoch', sessionId }, options)
    if (result.kind !== 'epoch') {
      throw new Error('journal reader returned no epoch')
    }
    return result.epoch
  }

  async readRunOnlyChats(sessionIds: readonly string[]): Promise<Map<string, JournalRunOnlyChat>> {
    this.assertOpen()
    if (sessionIds.length === 0) {
      return new Map()
    }
    const readFresh = async (ids: readonly string[]) => {
      const result = await this.readers.database({ kind: 'run-only-chats', sessionIds: ids })
      if (result.kind !== 'run-only-chats') {
        throw new Error('journal reader returned no run-only chats')
      }
      return new Map(result.chats)
    }
    return this.readOnly ? readFresh(sessionIds) : this.runOnlyChats.read(sessionIds, readFresh)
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
    { sessionId, workspaceId, agent }: AgentSessionJournalIdentity,
    savedAt = Date.now(),
    recover?: JournalOpenRecovery | 'locked',
    signal?: AbortSignal
  ) {
    signal?.throwIfAborted()
    return this.serialize(sessionId, async () => {
      signal?.throwIfAborted()
      assertJournalChatReadable(this.readOnly)
      if (recover === 'locked') {
        return this.openSnapshot(sessionId)
      }
      let epoch = await this.conversions.ensure(sessionId)
      if (epoch === null) {
        signal?.throwIfAborted()
        const founded = await this.writer.maintain({
          kind: 'import-finish',
          header: {
            sessionId,
            workspaceId,
            epoch: randomUUID(),
            head: {
              lastSequence: 0,
              highestFence: 0,
              contextBoundary: 0,
              lastActivityAt: 0,
              derivedTurnItemId: null,
              historyOrigin: null,
              queueFailureBoundary: 0,
              queuePauseMarks: { latestStop: null, resumedSequence: 0, reopenedSequence: 0 }
            }
          }
        })
        if (typeof founded !== 'string') {
          throw new Error('founded journal has no physical epoch')
        }
        epoch = founded
        this.conversions.rememberReady(sessionId, epoch)
      }
      signal?.throwIfAborted()
      const target = { sessionId, epoch, ownerToken: randomUUID() }
      try {
        const operation = { kind: 'open' as const, recover, agent }
        return { target, commit: await this.writer.write({ target, operation, savedAt }) }
      } catch (error) {
        if (!this.writer.recordsPending) {
          throw error
        }
      }
      return this.openSnapshot(sessionId, target.ownerToken)
    })
  }

  private async openSnapshot(sessionId: string, ownerToken = randomUUID()) {
    const head = await this.readers.point({ sessionId, operation: { kind: 'metadata' } })
    if (head.kind !== 'metadata') {
      throw new Error('journal reader returned no opening head')
    }
    const { cursor, queueRevision, queueWaitingCount, physicalCursor: value } = head
    const empty = { inputChanged: false, items: [], keys: [], inputKeys: [], effects: [] }
    const target = { sessionId, epoch: value.epoch, ownerToken }
    const commit: JournalWriterCommit = {
      cursor,
      queueRevision,
      queueWaitingCount,
      value,
      ...empty
    }
    return { target, commit }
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

  onSessionCommit: JournalSqlOwner['onSessionCommit'] = (listener) =>
    this.writer.onSessionCommit(listener)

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
    this.runOnlyChats.invalidate(null)
    this.maintenance.stop()
    await Promise.allSettled(this.sessions.values())
    await this.conversions.close()
    await this.maintenance.settled()
    await this.readers.close()
    await this.writer.close()
  }
}
