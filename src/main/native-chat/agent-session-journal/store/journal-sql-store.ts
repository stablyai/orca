import { receiptRow } from '../writing/journal-sql-receipt-row'
import type { JournalForkStageBegin, JournalForkInstall } from '../forks/journal-fork-stages'
import { chatMovePath, stageMovedChat, type MovedChat } from '../forks/chat-move-file'
import type { JournalSqlForkCopy } from '../forks/journal-sql-fork-copy'
import type { AgentSessionJournalOptions } from '../journal-store-contracts'
import * as automatic from '../submissions/journal-sql-automatic-submission'
import { JournalGoalAttachmentInverse } from '../writing/journal-goal-attachment-inverse'
import { agentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import type {
  AgentJournalItemIdentity,
  AgentJournalCursor,
  AgentSessionJournalIdentity
} from '#shared/agent-session/journal/agent-session-journal-identity'
import { readJournalSqlWorkAnswer } from '../current-work/journal-sql-work-answer'
import { JournalEpochReplacements } from '../context-epochs/journal-epoch-replacements'
import { journalWroteBeforeOpen, sameJournalCursor } from '../replay/journal-cursor'
import type { JournalSqlDatabase } from '../database/journal-sql-database'
import type { JournalSqlOwner } from '../journal-sql-owner'
import type { JournalWriterCommit } from '../writing/journal-writer-changes'
import type { JournalWriterOperation, JournalWriterTarget } from '../writing/journal-writer-command'
import type { JournalWriterHostFacts } from '../writing/journal-writer-host-facts'
import { journalSqlReads, type JournalSqlReads } from '../journal-sql-reads'
import type {
  JournalOperationReceipt,
  JournalReceiptStage,
  JournalStagedReceipt
} from '../writing/journal-row-writer'
import { AgentSessionJournalError } from '../writing/journal-write-guards'
import { recordCutChatSends } from '../../../telemetry/native-chat-cut-sends'
import { SqlJournalQueuedMessages, type JournalSqlQueueWrite } from './journal-sql-queued-messages'
import { SqlJournalReopenMarks } from '../queued-messages/journal-sql-reopen-marks'
import type { JournalQueueReopenCause } from '../queued-messages/queued-message-pause-marks'
import { SqlJournalStopMarks } from '../stops/journal-sql-stop-marks'
import { SqlJournalAppends } from './journal-sql-appends'
import type { JournalCurrentWorkAuthority } from '../status/journal-observer-read'
import type { JournalWorkRead, JournalWorkAnswer } from '../current-work/journal-work-read'
import type {
  JournalDomainHistoryRequest,
  JournalDomainHistoryWork
} from '../history/journal-domain-history-page'
import type { JournalDomainEditLeaseOutcome } from '../queued-messages/journal-domain-edit-leases'

/** Every writer command a live handle sends; the open command belongs to the database. */
export type JournalSqlStoreOperation = Exclude<JournalWriterOperation, { kind: 'open' }>

type JournalSqlStorePreparation = automatic.JournalAutomaticAnswers & {
  forkInstall?: JournalForkInstall
  facts?: Omit<JournalWriterHostFacts, 'identity'>
  receipt?: JournalOperationReceipt
  /** Adopt host facts staged by prepare only after the writer acknowledges their commit. */
  settle?: (commit: JournalWriterCommit | undefined) => void
}

/** Capture host facts once before admission; adopt staged state only after acknowledgement. */
export type JournalSqlStorePrepare = (
  context: JournalReceiptStage
) => JournalSqlStorePreparation | Promise<JournalSqlStorePreparation>

type JournalHistoryAsk = Omit<JournalDomainHistoryRequest, 'sessionId'>

/** A live ownership token and worker ports; no reduced chat or writable connection lives here. */
export class SqlAgentSessionJournal extends SqlJournalAppends {
  private readonly goalAttachments: JournalGoalAttachmentInverse
  readonly reads: JournalSqlReads
  readonly stopMarks: SqlJournalStopMarks
  readonly queuedMessages: SqlJournalQueuedMessages
  private readonly reopenMarks = new SqlJournalReopenMarks()
  private readonly openedThrough: AgentJournalCursor
  private acknowledged: AgentJournalCursor
  /** Commits dispatched and not yet adopted; only their acknowledgements move `cursor`. */
  commitsInFlight = 0
  private closed = false
  private closing: Promise<void> | undefined
  private listener: ((commit: JournalWriterCommit) => void) | undefined
  // A deletion can remove the carrier even when the public epoch stays the same.
  retainedHandoffs: { catchUp?: string; switchFence?: number } = {}
  readonly epochReplacements = new JournalEpochReplacements()
  readonly stateDirectory: string

  private constructor(
    private readonly database: JournalSqlDatabase,
    readonly identity: AgentSessionJournalIdentity,
    private target: JournalWriterTarget,
    private readonly now: () => number,
    opened: JournalWriterCommit,
    readonly locked: boolean
  ) {
    super()
    this.stateDirectory = database.stateDirectory
    this.goalAttachments = new JournalGoalAttachmentInverse(identity.sessionId)
    this.reads = journalSqlReads(database.readers, identity.sessionId)
    this.stopMarks = new SqlJournalStopMarks(this.reads, (run) => this.readInOrder(run))
    this.queuedMessages = new SqlJournalQueuedMessages(
      {
        read: (operation) => this.reads.queue(operation),
        write: async (operation: JournalSqlQueueWrite, receipt) =>
          (await this.write(operation, receipt && (() => ({ receipt })))).value,
        edit: (operation) =>
          this.answerOf<JournalDomainEditLeaseOutcome>(
            this.write({ kind: 'edit-lease', operation })
          )
      },
      this.reopenFloor,
      now,
      opened.queueRevision ?? `${target.epoch}:0`,
      opened.queueWaitingCount
    )
    // The open operation returns its physical position before ordinary recovery.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the open command returns the physical cursor captured before recovery.
    this.openedThrough = { ...(opened.value as AgentJournalCursor) }
    this.reopenMarks.adopt(opened.openRecovery?.reopenFloor ?? null)
    this.acknowledged = { ...opened.cursor }
    this.queuedMessages.editLeases.adoptDeadline(opened.publication?.editDeadline ?? null)
  }

  static async open(options: AgentSessionJournalOptions): Promise<SqlAgentSessionJournal> {
    const { database, identity } = options
    const now = options.now ?? Date.now
    const { target, commit } = await database.openSession(
      identity,
      now(),
      options.locked ? 'locked' : options.keptWriter ? 'keptWriter' : options.recover,
      options.signal
    )
    for (const failure of commit.openRecovery?.failures ?? []) {
      options.onRecoveryFailure?.(failure)
    }
    recordCutChatSends(commit.openRecovery?.cutSends)
    // The database drains admitted writes on close. An opening command takes no edit leases.
    options.signal?.throwIfAborted()
    return new SqlAgentSessionJournal(database, identity, target, now, commit, !!options.locked)
  }

  /** The immutable physical position this handle opened at; never the reopen floor. */
  openingCursor = (): AgentJournalCursor => ({ ...this.openedThrough })
  /** Fallback reopen boundary until this handle's mark commits; usually null. */
  reopenFloor = (): ReturnType<SqlJournalReopenMarks['floor']> => this.reopenMarks.floor()
  retainRestartHold = () => this.reopenMarks.retainRestart(this.physicalCursor())
  cursor = (): AgentJournalCursor => ({ ...this.acknowledged })
  physicalCursor = (): AgentJournalCursor => ({
    epoch: this.target.epoch,
    sequence: this.acknowledged.sequence
  })
  observationHandle = (): string => this.target.ownerToken
  /** Count a send in flight for this chat, from admission until its dispatch settles. */
  holdSending = (): (() => void) => this.database.sending.hold(this.identity.sessionId)
  get isClosed(): boolean {
    return this.closed
  }
  wroteBeforeOpen = (sequence: number | undefined): boolean =>
    journalWroteBeforeOpen(this.physicalCursor(), this.openedThrough, sequence)

  /** Nonthrowing publication runs on the command lane, after receipts have adopted COMMIT. */
  observeCommits(listener: (commit: JournalWriterCommit) => void): () => void {
    const registered: typeof listener = (commit) => listener(commit)
    this.listener = registered
    return () => {
      if (this.listener === registered) {
        this.listener = undefined
      }
    }
  }

  protected writeCommand(
    operation: JournalSqlStoreOperation,
    prepare?: JournalSqlStorePrepare
  ): Promise<JournalWriterCommit> {
    if (this.locked) {
      return Promise.reject(
        new AgentSessionJournalError('journal_read_only', 'Chat is read-only during a move')
      )
    }
    const written = this.admit(async (writer) => {
      const savedAt = this.now()
      const context: JournalReceiptStage = { savedAt, row: receiptRow(operation) }
      const preparation = (await prepare?.(context)) ?? {}
      const stopSettle = this.stopMarks.fact()
      const facts: JournalWriterHostFacts = {
        identity: this.identity,
        openedThrough: this.openedThrough,
        goals: this.goalAttachments.snapshot(),
        reopenFloor: this.reopenFloor(),
        ...(stopSettle ? { stopSettle } : {}),
        ...preparation.facts
      }
      let staged: JournalStagedReceipt | undefined
      let commit: JournalWriterCommit | undefined
      this.commitsInFlight += 1
      try {
        if (preparation.receipt) {
          if (!preparation.receipt.stage) {
            throw new Error('a SQL journal receipt requires worker staging')
          }
          staged = await preparation.receipt.stage(context)
        }
        const queue = this.queuedMessages
        facts.releasedMailTurn = queue.releasedMailTurn
        facts.heldModels = queue.heldModels
        facts.heldSubmissions = queue.heldSubmissions
        const command = {
          target: this.target,
          operation,
          facts,
          savedAt,
          ...this.database.sending.urgency(this.identity.sessionId, preparation.forkInstall),
          ...(staged ? { effects: staged.effects } : {}),
          ...(preparation.forkInstall ? { forkInstall: preparation.forkInstall } : {})
        }
        commit =
          operation.kind === 'automatic-submission' || operation.kind === 'send-admission'
            ? await automatic.writeJournalAutomaticSubmission(writer, command, preparation, queue)
            : await writer.write(command)
        preparation.settle?.(commit)
        staged?.settle(commit.receiptWritten ? commit.effects : undefined)
        this.stopMarks.observeCommit(operation.kind, commit.forkInstalled)
        queue.adoptCommit(commit, operation.kind)
        if (
          commit.publication?.removedItemIds?.length ||
          operation.kind === 'epoch-replace' ||
          commit.forkInstalled
        ) {
          this.retainedHandoffs = {}
        }
        if (commit.forkInstalled) {
          this.epochReplacements.notify(Promise.resolve(commit))
        }
        if (operation.kind === 'epoch-replace' || commit.forkInstalled) {
          // Public context identities need not equal the physical epoch a command targets.
          const installed = commit.forkInstalled?.epoch
          const epoch = installed ?? (await this.database.sessionEpoch(this.identity.sessionId))
          if (epoch === null) {
            throw new Error('a committed journal replacement has no physical epoch')
          }
          this.database.rememberSessionEpoch(this.identity.sessionId, epoch)
          this.target = { ...this.target, epoch }
          this.reopenMarks.keepEpoch(epoch)
        }
      } catch (error) {
        if (!commit) {
          preparation.settle?.(undefined)
          staged?.settle(undefined)
        }
        this.stopMarks.invalidate()
        this.queuedMessages.invalidateWaitingCount()
        throw error
      } finally {
        // The adoption below follows synchronously, so no read runs between.
        this.commitsInFlight -= 1
      }
      if (commit.goals) {
        this.goalAttachments.adopt(commit.goals)
      }
      const advanced = !sameJournalCursor(this.acknowledged, commit.cursor)
      this.acknowledged = { ...commit.cursor }
      if (advanced || commit.inputChanged || commit.items.length > 0) {
        this.listener?.(commit)
      }
      return commit
    })
    return this.epochReplacements.notifyFor(operation.kind, written)
  }

  stageFork(
    copy: JournalSqlForkCopy,
    input: Omit<JournalForkStageBegin, 'target' | 'identity' | 'source'>
  ): Promise<JournalForkInstall> {
    const { source } = copy.input
    if (source.capability === 'move') {
      throw new Error('chat_move_requires_file')
    }
    return this.admit((writer) =>
      copy.stage(writer, {
        ...input,
        target: this.target,
        identity: this.identity,
        source
      })
    )
  }

  async stageMove(
    move: MovedChat,
    input: Omit<JournalForkStageBegin, 'target' | 'identity' | 'source'>
  ): Promise<JournalForkInstall> {
    const { target, identity, stateDirectory } = this
    const path = chatMovePath(stateDirectory, move.file, 'in')
    try {
      const { receiveAssets } = await import('../forks/chat-move-assets')
      const source = {
        ...move,
        path,
        assets: await receiveAssets(stateDirectory, target.sessionId, path, move.file, move.botMove)
      }
      return await this.admit((writer) =>
        stageMovedChat(writer, { ...input, target, identity, source })
      )
    } catch (error) {
      this.discardUnfinishedMove()
      throw error
    }
  }

  /** The unfinished chat goes to the forgotten chats' cleanup; a retry under its id founds a new one. */
  private discardUnfinishedMove(): void {
    this.database.conversions.forgetReady(this.target.sessionId)
    this.database.requestSweep()
  }

  async abortFork(installation: JournalForkInstall): Promise<void> {
    await this.admit((writer) => writer.maintain({ kind: 'fork-abort', token: installation.token }))
    if (installation.move) {
      this.discardUnfinishedMove()
    }
    this.database.requestSweep()
  }

  keepGoalAttachments(identity: AgentJournalItemIdentity): Promise<void> {
    return this.readInOrder(() => this.goalAttachments.keep(agentJournalItemKey(identity)))
  }

  /** Mark preexisting cards; failed writes retain a conservative reopenFloor and throw. */
  markQueueReopen(fence: number, cause: JournalQueueReopenCause, since?: number): Promise<void> {
    return this.reopenMarks.mark(
      async () => {
        const answer = await this.readInOrder((reads) =>
          reads.queue({ kind: 'reopen-mark', facts: this.queuedMessages.facts() })
        )
        if (answer.kind !== 'reopen-mark') {
          throw new Error(`journal queue reader answered ${answer.kind} for reopen-mark`)
        }
        return { awaits: answer.awaits, epoch: this.target.epoch, since: answer.since }
      },
      () =>
        this.answerOf<number | null>(
          this.write({ kind: 'queue-reopen-mark', fence, cause, since })
        ),
      since,
      cause
    )
  }

  /** Hold preceding commands through reads and synchronous non-journal owner effects.
   * Never admit a nested journal operation or await its barrier inside this callback. */
  readInOrder<T>(read: (reads: JournalSqlReads) => T | Promise<T>): Promise<T> {
    return this.admit(() => read(this.reads))
  }

  /** One reader snapshot answers the page and, when asked, current work beside it. */
  history(request: JournalHistoryAsk, work?: JournalDomainHistoryWork, signal?: AbortSignal) {
    const sessionId = this.identity.sessionId
    return this.database.readers.domainHistoryFrame({ ...request, sessionId }, work, signal)
  }

  readWork<K extends JournalWorkRead['kind']>(
    capture: () => JournalCurrentWorkAuthority,
    operation: Extract<JournalWorkRead, { kind: K }>,
    signal?: AbortSignal
  ): Promise<JournalWorkAnswer<K>> {
    return readJournalSqlWorkAnswer(this, capture, operation, signal)
  }

  /** Refuse admission now; already admitted work retains its ownership until it drains. */
  close(): Promise<void> {
    if (this.closing) {
      return this.closing
    }
    this.queuedMessages.editLeases.dispose()
    const released = this.locked
      ? Promise.resolve()
      : this.write({ kind: 'edit-lease', operation: { kind: 'release-owner' } })
    this.closed = true
    return (this.closing = released.then(() => undefined))
  }

  private admit<T>(
    run: (writer: Pick<JournalSqlOwner, 'write' | 'effects' | 'maintain'>) => T | Promise<T>
  ): Promise<T> {
    if (this.closed) {
      return Promise.reject(
        new AgentSessionJournalError(
          'journal_closed',
          `the journal for ${this.identity.sessionId} is closed`
        )
      )
    }
    return this.database.serialize(this.identity.sessionId, run)
  }
}
