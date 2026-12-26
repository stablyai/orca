import type { JournalReopenFloor } from '../queued-messages/queued-message-pause-marks'
import type {
  JournalSqlQueueFacts,
  JournalSqlQueueRead,
  JournalSqlQueueReadResult
} from '../queued-messages/journal-sql-queue-read'
export type {
  JournalSqlQueueFacts,
  JournalSqlQueueRead,
  JournalSqlQueueReadResult
} from '../queued-messages/journal-sql-queue-read'
import type { JournalCurrentWorkAuthority } from '../status/journal-observer-read'
import type { JournalLatestStop } from '../context-epochs/journal-stop-turn-end'
import type { AgentMessageSource } from '../../../../shared/agent-session/journal/agent-session-message-source'
import type { QueuedMessageOwed } from '../queued-messages/queued-message-consume-error'
import type { JournalMailCustody } from '../writing/journal-writer-host-facts'
import type { AgentJournalMessageItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionExecutionOptions } from '../../../../shared/agent-session/options/protocol/agent-session-execution-options'
import type { StructuredAgentSessionTargetSelection } from '../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import type {
  AgentSessionQueuedMessageMoveAnchor,
  AgentSessionQueuedMessageMoveResult,
  AgentSessionQueuedMessageUpdateResult
} from '../../../../shared/agent-session/requests/agent-session-queued-message-wire'
import type { DerivedQueuePause } from '../queued-messages/queued-message-pause'
import type {
  QueuedMessageHoldReason,
  QueuedMessageRow
} from '../queued-messages/queued-message-table'
import type { QueuedMessageUpdate } from '../queued-messages/queued-message-update'
import type {
  JournalDomainEditLeaseOperation,
  JournalDomainEditLeaseOutcome
} from '../queued-messages/journal-domain-edit-leases'
import { journalMailSenderKey } from '../writing/journal-writer-host-facts'
import type { JournalOperationReceipt } from '../writing/journal-row-writer'
import { SqlQueuedMessageEditLeases } from '../queued-messages/journal-sql-edit-leases'
import type { JournalReturnedCard } from '../queued-messages/journal-domain-queue-reads'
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
        steerWithRunningTurnOptions?: true
        followsChatModel?: true
        deliveryMode?: 'queue' | 'steer'
        unattended?: boolean
      }
    }
  | { kind: 'queue-update'; input: QueuedMessageUpdate }
  | { kind: 'queue-hold'; messageIds: readonly string[]; reason: QueuedMessageHoldReason }
  /** A Stop took these waiting cards back: they return, read as stopped before they were sent. */
  | { kind: 'queue-return'; messageIds: readonly string[] }
  | { kind: 'queue-withdraw'; messageIds: readonly string[]; systemMail?: true }
  | { kind: 'queue-move'; input: { messageId: string } & AgentSessionQueuedMessageMoveAnchor }
  /** Sends the card into the running turn once the agent can take it. */
  | { kind: 'queue-steer'; messageId: string; keepQueued?: true; returnedAs?: string }

type JournalSqlQueuePick =
  | Omit<Extract<JournalSqlQueueRead, { kind: 'eligible-input-card' }>, 'facts'>
  | Omit<Extract<JournalSqlQueueRead, { kind: 'next-input-card' }>, 'facts'>

/**
 * The one ordered queue of a SQL journal: every read is a named procedure on a reader snapshot and
 * every change is the writer's queue command. Nothing about the cards is retained here.
 */
export class SqlJournalQueuedMessages {
  /** Read-only custody for each sender's mail or Task; the host installs its orchestration owner once. */
  messageOwed: ((source: AgentMessageSource) => QueuedMessageOwed) | undefined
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

  /** Runs a card pick, answering custody only for the cards it reaches: none while nothing can go. */
  async pickWithCustody<T>(
    pick: (facts: JournalSqlQueueFacts) => Promise<T>,
    unanswered: (answer: T) => AgentMessageSource | undefined
  ): Promise<T> {
    const mail: [string, QueuedMessageOwed][] = []
    for (;;) {
      const answer = await pick(this.facts(mail))
      const source = unanswered(answer)
      if (!source) {
        return answer
      }
      mail.push([journalMailSenderKey(source), this.messageOwed?.(source) ?? 'owed'])
    }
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
    return (await this.read({ kind: 'get', messageId }, 'get')).card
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
    allowSteer: boolean
  ): Promise<QueuedMessageRow | null> {
    return this.pickCard({ kind: 'eligible-input-card', authority, allowSteer, now: this.now() })
  }

  async nextInputCard(automatic = true, steer = false): Promise<QueuedMessageRow | null> {
    return this.pickCard({ kind: 'next-input-card', automatic, steer, now: this.now() })
  }

  private async pickCard(operation: JournalSqlQueuePick): Promise<QueuedMessageRow | null> {
    const result = await this.pickWithCustody(
      async (facts) => {
        const answer = await this.port.read({ ...operation, facts })
        if (answer.kind !== 'eligible-input-card' && answer.kind !== 'next-input-card') {
          throw new Error(`journal queue reader answered ${answer.kind} for ${operation.kind}`)
        }
        return answer
      },
      ({ custody }) => custody
    )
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

  async update(input: QueuedMessageUpdate): Promise<AgentSessionQueuedMessageUpdateResult> {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: queue-update returns its wire update result from the writer command.
    const result = (await this.port.write({
      kind: 'queue-update',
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

  /** Queues a message that came back only for the chat's account, if its body is still `fingerprint`. */
  async releaseReturned(messageId: string, fingerprint: string): Promise<boolean> {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: queue-steer returns the card from its writer command.
    const card = (await this.port.write({
      kind: 'queue-steer',
      messageId,
      keepQueued: true,
      returnedAs: fingerprint
    })) as QueuedMessageRow | null
    return card?.state === 'waiting'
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
