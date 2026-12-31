import type { JournalRequestEvent } from '../request-failures/journal-request-failure'
import type { JournalOpenRecoveryResult } from './journal-sql-open-command'
import type { AgentJournalCursor } from '#shared/agent-session/journal/agent-session-journal-identity'
import type { JournalWriterEffectResult } from '../journal-writer-effects'
import type { JournalGoalAttachmentSnapshot } from './journal-goal-attachment-inverse'
import type { UsageLimitContinueIdentity } from '#shared/agent-session/lifecycle/stopping/agent-session-usage-limit-continue'
import type {
  AgentJournalRenderItem,
  AgentJournalPosition,
  AgentJournalAcceptanceReceipt
} from '#shared/agent-session/journal/agent-session-journal-types'
import type { QueuedMessageRow } from '../queued-messages/queued-message-table'
import type { JournalSqlAcceptedInputs } from '../submissions/journal-sql-accepted-inputs'
import { SENT_SESSION_REQUEST_PRESENTATION } from '#shared/native-chat/transcript/events/sent-session-request'
import { agentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'

export type JournalPromptDispatch = {
  clientMessageId: string
  queuedMessageId?: string
  state: 'pending' | 'accepted' | 'rejected' | 'unknown'
}

export type JournalWriterPublication = {
  toolCompletions?: JournalToolCompletion[]
  resetPrompts?: true
  promptDispatches?: JournalPromptDispatch[]
  /** Whole in the writer; the copy posted to main is bounded (history catch-up messages are `journalPreviewSkeleton`s), so read bodies from the journal. */
  items: AgentJournalRenderItem[]
  insertedItemIds?: string[]
  cards: QueuedMessageRow[]
  insertedCardIds?: string[]
  receipts: AgentJournalAcceptanceReceipt[]
  removedItemIds?: string[]
  invalidatedItemIds?: string[]
  placements?: { messageId: string; position: number }[]
  acceptedInputs?: JournalSqlAcceptedInputs
  editDeadline?: number | null
  referencedUploads?: string[]
}

export type JournalToolCompletion = AgentJournalPosition & {
  itemId: string
  turnItemId?: string
  attempt?: number
  name: string
  outcome: 'completed' | 'failed' | 'interrupted' | 'unverifiable'
  exitCode?: number
}

/** Revisions keep their original placement. Capture the first terminal write before steps coalesce. */
export function noteJournalToolCompletion(
  result: Pick<JournalWriterPublication, 'toolCompletions'>,
  item: AgentJournalRenderItem,
  previous: AgentJournalRenderItem | undefined,
  scope: AgentJournalRenderItem['turnScope'],
  sequence: number,
  index = 0
): void {
  const { body, itemId, attempt } = item
  if (item.recovered || (body.kind !== 'tool-call' && body.kind !== 'diff')) {
    return
  }
  const turnItemId = scope?.kind === 'turn' ? scope.turnItemId : undefined
  const helperTurn = body.kind === 'tool-call' ? body.codexHelperTurnId : undefined
  const running =
    previous?.body.kind === 'tool-call' && previous.body.state === 'running'
      ? previous.body
      : undefined
  // Providers may reuse a tool id on a later turn. The stored row keeps the original turn.
  const newTurn =
    helperTurn && previous?.body.kind === 'tool-call'
      ? helperTurn !== previous.body.codexHelperTurnId
      : turnItemId &&
        previous?.turnScope?.kind === 'turn' &&
        turnItemId !== previous.turnScope.turnItemId
  if (previous && !running && !newTurn && previous.attempt === attempt) {
    return
  }
  const tool = body.kind === 'tool-call' ? body : running
  const outcome = body.kind === 'diff' ? 'completed' : (body.endedAs ?? body.state)
  if (!tool || outcome === 'running') {
    return
  }
  result.toolCompletions ??= []
  result.toolCompletions.push({
    itemId,
    turnItemId: helperTurn ?? turnItemId,
    attempt,
    sequence,
    index,
    name: tool.name,
    outcome,
    ...(body.kind === 'tool-call' && body.exitCode !== undefined ? { exitCode: body.exitCode } : {})
  })
}

export function journalPlanWrite(
  item: AgentJournalRenderItem,
  epoch: string
): NonNullable<JournalWriterCommit['planWrite']> {
  return {
    epoch,
    turnItemId: item.turnScope?.kind === 'turn' ? item.turnScope.turnItemId : null,
    revision: `${item.itemId}:${item.revision}`,
    running: item.body.kind === 'tool-call' && item.body.state === 'running'
  }
}

export type JournalWriterCommit = {
  planWrite?: {
    epoch: string
    turnItemId: string | null
    revision: string
    running: boolean
  }
  forkInstalled?: { epoch: string; boundary: { kind: 'start' } | { kind: 'item'; itemId: string } }
  openRecovery?: JournalOpenRecoveryResult
  requestEvents?: JournalRequestEvent[]
  publication?: JournalWriterPublication
  cursor: AgentJournalCursor
  inputChanged: boolean
  queueRevision?: string
  queueWaitingCount?: number
  keys: { collection: string; key: unknown; deleted: boolean }[]
  items: (
    | { itemId: string; deleted: true; revision: number }
    | { itemId: string; deleted: false; revision: number; sequence: number; sequenceIndex: number }
  )[]
  /** First presence before this command changed a submission key; captures ignore older cursors. */
  inputKeys: [string, boolean][]
  effects: JournalWriterEffectResult[]
  /** The command's receipt was written in its transaction; absent when it rolled back or wrote none. */
  receiptWritten?: true
  /** The operation's own serializable answer (a cursor, card, update or move result). */
  value?: unknown
  /** The host adopts this copy of its goal attachment proofs after COMMIT. */
  goals?: JournalGoalAttachmentSnapshot
  /** The host adopts its staged stopped-cut withdrawal only when the writer applied it. */
  withdrewCut?: UsageLimitContinueIdentity
}

const sentRequestItemPrefix = agentJournalItemKey({
  provider: 'orca',
  clientMessageId: `${SENT_SESSION_REQUEST_PRESENTATION}:`
})

/** The transcript needs this creation fact even though no agent work changed. */
export function isDisplayOnlySentRequest(commit: JournalWriterCommit): boolean {
  const publication = commit.publication
  const item = publication?.items[0]
  return (
    !commit.inputChanged &&
    !commit.openRecovery &&
    !commit.forkInstalled &&
    !commit.requestEvents?.length &&
    commit.items.length === 1 &&
    publication?.items.length === 1 &&
    publication.insertedItemIds?.length === 1 &&
    item?.body.kind === 'status' &&
    item.body.presentation === SENT_SESSION_REQUEST_PRESENTATION &&
    item.itemId.startsWith(sentRequestItemPrefix)
  )
}
