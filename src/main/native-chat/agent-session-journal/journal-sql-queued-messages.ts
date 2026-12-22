import type { JournalReopenFloor } from './queued-messages/queued-message-pause-marks'
import type {
  JournalSqlQueueFacts,
  JournalSqlQueueRead,
  JournalSqlQueueReadResult
} from './journal-sql-queue-read'
export type {
  JournalSqlQueueFacts,
  JournalSqlQueueRead,
  JournalSqlQueueReadResult
} from './journal-sql-queue-read'
import type { JournalCurrentWorkAuthority } from './journal-observer-read'
import type { JournalLatestStop } from './context-epochs/journal-stop-turn-end'
import {
  orchestrationMailNotice,
  type AgentMessageSource
} from '../../../shared/agent-session/journal/agent-session-message-source'
import type { QueuedMessageOwed } from './queued-messages/queued-message-consume-error'
import type { JournalMailCustody } from './journal-writer-host-facts'
import type { AgentJournalMessageItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionExecutionOptions } from '../../../shared/agent-session/options/protocol/agent-session-execution-options'
import type { StructuredAgentSessionTargetSelection } from '../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import type {
  AgentSessionQueuedMessageMoveAnchor,
  AgentSessionQueuedMessageMoveResult,
  AgentSessionQueuedMessageUpdateResult
} from '../../../shared/agent-session/requests/agent-session-queued-message-wire'
import type { DerivedQueuePause } from './queued-messages/queued-message-pause'
import type {
  QueuedMessageHoldReason,
  QueuedMessageRow
} from './queued-messages/queued-message-table'
import type { QueuedMessageUpdate } from './queued-messages/queued-message-update'
import type {
  JournalDomainEditLeaseOperation,
  JournalDomainEditLeaseOutcome
} from './journal-domain-edit-leases'
import { journalMailSenderKey } from './journal-writer-host-facts'
import type { JournalOperationReceipt } from './writing/journal-row-writer'
import { SqlQueuedMessageEditLeases } from './journal-sql-edit-leases'
import type { JournalReturnedCard } from './journal-domain-queue-reads'
import type { WriterRetryFacts } from './queued-messages/journal-writer-intent'
import type { AttachmentEdit } from './queued-messages/journal-attachment-check'
export type JournalSqlQueuePort = {
  read: <K extends JournalSqlQueueRead['kind']>(
    operation: Extract<JournalSqlQueueRead, { kind: K }>
  ) => Promise<JournalSqlQueueReadResult>
  write: (operation: JournalSqlQueueWrite, receipt?: JournalOperationReceipt) => Promise<unknown>
  edit: (operation: JournalDomainEditLeaseOperation) => Promise<JournalDomainEditLeaseOutcome>
}

export type JournalSqlQueueWrite =
  | {
      kind: 'queue-insert'
      retryFacts?: WriterRetryFacts
      input: {
        messageId: string
        body: AgentJournalMessageItem
        requireAttachments?: true
        /** A card moved from another chat keeps whatever hold it had there. */
        holdReason?: string
        options?: AgentSessionExecutionOptions
        optionsAgent?: string
        targetSelection?: StructuredAgentSessionTargetSelection
        steerIntoTurnItemId?: string
        deliveryMode?: 'queue' | 'steer'
        unattended?: boolean
      }
    }
  | { kind: 'queue-update'; input: QueuedMessageUpdate; attachmentEdit?: AttachmentEdit }
  | { kind: 'queue-hold'; messageIds: readonly string[]; reason: QueuedMessageHoldReason }
  /** A Stop took these waiting cards back: they return, read as stopped before they were sent. */
  | { kind: 'queue-return'; messageIds: readonly string[] }
  | { kind: 'queue-withdraw'; messageIds: readonly string[]; systemMail?: true }
  | { kind: 'queue-move'; input: { messageId: string } & AgentSessionQueuedMessageMoveAnchor }
  /** Sends the card into the running turn once the agent can take it. */
  | { kind: 'queue-steer'; messageId: string; keepQueued?: true }

/**
 * The one ordered queue of a SQL journal: every read is a named procedure on a reader snapshot and
 * every change is the writer's queue command. Nothing about the cards is retained here.
 */
export class SqlJournalQueuedMessages {
  /** Read-only custody for each sender; the host installs its orchestration owner once. */
  mailOwed: ((source: AgentMessageSource) => QueuedMessageOwed) | undefined
  mailRelease?: { turnItemId: string; current: () => boolean }

  get releasedMailTurn(): string | undefined {
    // A blocked claim needs a fresh wake even if the same turn clears again before the sweep.
    if (this.mailRelease && !this.mailRelease.current()) {
      this.mailRelease = undefined
    }
    return this.mailRelease?.turnItemId
  }

  readonly editLeases: SqlQueuedMessageEditLeases
  private revisionKey: string
  private waitingCardCount: number | undefined

  constructor(
    private readonly port: JournalSqlQueuePort,
    private readonly reopenFloor: () => JournalReopenFloor | null,
    private readonly now: () => number,
    revision: string,
    waitingCount?: number
  ) {
    this.revisionKey = revision
    this.waitingCardCount = waitingCount
    this.editLeases = new SqlQueuedMessageEditLeases(port.edit, now)
  }

  /** The host facts every queue read and write carries. */
  facts(mail?: JournalMailCustody): JournalSqlQueueFacts {
    return {
      reopenFloor: this.reopenFloor(),
      releasedMailTurn: this.releasedMailTurn,
      ...(mail?.length ? { mail } : {})
    }
  }

  answerMail(cards: readonly QueuedMessageRow[]): JournalMailCustody {
    const mail = new Map<string, QueuedMessageOwed>()
    for (const card of cards) {
      const source = card.body.from
      if (card.state !== 'waiting' || !source || !orchestrationMailNotice(source)) {
        continue
      }
      const sender = journalMailSenderKey(source)
      if (!mail.has(sender)) {
        mail.set(sender, this.mailOwed?.(source) ?? 'owed')
      }
    }
    return [...mail]
  }

  async failureHolds(): Promise<boolean> {
    return (await this.read({ kind: 'failure-holds' }, 'failure-holds')).held
  }

  /** Whether an editor holds this card now, as the drain's own selection reads it. */
  async editHeld(messageId: string): Promise<boolean> {
    return (await this.read({ kind: 'edit-held', messageId, now: this.now() }, 'edit-held')).held
  }

  /** The cards failed sends returned, in queue order. */
  async returned(): Promise<JournalReturnedCard[]> {
    return (await this.read({ kind: 'returned', now: this.now() }, 'returned')).cards
  }

  async list() {
    return (await this.read({ kind: 'list' }, 'list')).cards
  }

  async get(messageId: string): Promise<QueuedMessageRow | null> {
    return (await this.getForSend(messageId)).card
  }

  getForSend(messageId: string) {
    return this.read({ kind: 'get', messageId }, 'get')
  }

  revision = (): string => this.revisionKey
  adoptRevision = (revision: string): void => {
    this.revisionKey = revision
  }

  waitingCount = (): number | undefined => this.waitingCardCount
  adoptWaitingCount = (count: number): void => {
    this.waitingCardCount = count
  }
  invalidateWaitingCount = (): void => {
    this.waitingCardCount = undefined
  }

  adoptCommit(
    commit: {
      queueRevision?: string
      queueWaitingCount?: number
      publication?: { editDeadline?: number | null }
    },
    operationKind: string
  ): void {
    if (commit.queueRevision !== undefined) {
      this.revisionKey = commit.queueRevision
    }
    if (commit.queueWaitingCount !== undefined) {
      this.waitingCardCount = commit.queueWaitingCount
    }
    if (commit.publication?.editDeadline !== undefined) {
      this.editLeases.adoptDeadline(commit.publication.editDeadline)
    } else if (operationKind === 'epoch-replace') {
      this.editLeases.adoptDeadline(null)
    }
  }

  async clearedThrough(): Promise<number> {
    return (await this.read({ kind: 'cleared-through' }, 'cleared-through')).sequence
  }

  async eligibleInputCard(
    authority: JournalCurrentWorkAuthority,
    allowSteer: boolean,
    cards?: readonly QueuedMessageRow[]
  ): Promise<QueuedMessageRow | null> {
    const result = await this.port.read({
      kind: 'eligible-input-card',
      authority,
      allowSteer,
      now: this.now(),
      facts: this.facts(this.answerMail(cards ?? (await this.list())))
    })
    if (result.kind !== 'eligible-input-card') {
      throw new Error('journal queue reader returned another selection')
    }
    return result.card
  }

  async nextInputCard(
    automatic = true,
    steer = false,
    cards?: readonly QueuedMessageRow[]
  ): Promise<QueuedMessageRow | null> {
    const mail = this.answerMail(cards ?? (await this.list()))
    const result = await this.port.read({
      kind: 'next-input-card',
      automatic,
      steer,
      now: this.now(),
      facts: this.facts(mail)
    })
    if (result.kind !== 'next-input-card') {
      throw new Error(`journal queue reader answered ${result.kind} for next-input-card`)
    }
    return result.card
  }

  async pauses(): Promise<DerivedQueuePause[]> {
    return (await this.read({ kind: 'pauses' }, 'pauses')).pauses
  }

  async userStopInForce(): Promise<JournalLatestStop | null> {
    return (await this.read({ kind: 'user-stop-in-force' }, 'user-stop-in-force')).stop
  }

  insert(
    input: Extract<JournalSqlQueueWrite, { kind: 'queue-insert' }>['input'],
    receipt?: JournalOperationReceipt
  ): Promise<QueuedMessageRow> {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: queue-insert returns the card from its writer command.
    return this.port.write({ kind: 'queue-insert', input }, receipt) as Promise<QueuedMessageRow>
  }

  async update(
    input: QueuedMessageUpdate,
    attachmentEdit?: AttachmentEdit
  ): Promise<AgentSessionQueuedMessageUpdateResult> {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: queue-update returns its wire update result from the writer command.
    const result = (await this.port.write({
      kind: 'queue-update',
      attachmentEdit,
      input
    })) as AgentSessionQueuedMessageUpdateResult
    return result
  }

  async hold(input: {
    messageIds: readonly string[]
    reason: QueuedMessageHoldReason
  }): Promise<void> {
    await this.port.write({ kind: 'queue-hold', ...input })
  }

  async returnStopped(messageIds: readonly string[]): Promise<void> {
    await this.port.write({ kind: 'queue-return', messageIds })
  }

  async withdraw(
    messageIds: readonly string[],
    receipt?: JournalOperationReceipt,
    systemMail = false
  ): Promise<QueuedMessageRow[]> {
    if (messageIds.length === 0) {
      return []
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: queue-withdraw returns the cards its writer command withdrew.
    return (await this.port.write(
      { kind: 'queue-withdraw', messageIds, ...(systemMail ? { systemMail: true } : {}) },
      receipt
    )) as QueuedMessageRow[]
  }

  move(
    input: { messageId: string } & AgentSessionQueuedMessageMoveAnchor,
    receipt?: JournalOperationReceipt
  ): Promise<AgentSessionQueuedMessageMoveResult> {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: queue-move returns its wire move result from the writer command.
    return this.port.write(
      { kind: 'queue-move', input },
      receipt
    ) as Promise<AgentSessionQueuedMessageMoveResult>
  }

  steerWhenReady(messageId: string, keepQueued = false): Promise<QueuedMessageRow | null> {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: queue-steer returns the card from its writer command.
    return this.port.write({
      kind: 'queue-steer',
      messageId,
      ...(keepQueued ? { keepQueued: true as const } : {})
    }) as Promise<QueuedMessageRow | null>
  }

  private async read<K extends Exclude<JournalSqlQueueRead['kind'], 'next-input-card'>>(
    operation: Omit<Extract<JournalSqlQueueRead, { kind: K }>, 'facts'>,
    kind: K
  ): Promise<Extract<JournalSqlQueueReadResult, { kind: K }>> {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the operation is the named read K with its facts attached.
    const request = { ...operation, facts: this.facts() } as Extract<
      JournalSqlQueueRead,
      { kind: K }
    >
    const result = await this.port.read(request)
    if (result.kind !== kind) {
      throw new Error(`journal queue reader answered ${result.kind} for ${kind}`)
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the discriminant was checked above.
    return result as Extract<JournalSqlQueueReadResult, { kind: K }>
  }
}
