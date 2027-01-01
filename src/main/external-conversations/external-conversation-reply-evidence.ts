import type { ConnectorClaimCut } from '../native-chat/agent-session-wire/recovery/structured-agent-session-connector-claims'
import { agentJournalSubmissionProvenUnwritten } from '#shared/agent-session/requests/agent-session-queued-submission'
import { agentJournalSubmissionKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../shared/agent-session/journal/agent-session-journal-types'
import type {
  AgentJournalConnectorClaim,
  AgentJournalConnectorDelivery
} from '../../shared/agent-session/journal/agent-journal-bot-message-fields'
import type { ConnectorReplyCutJournal } from '../connector-cloud/connector-reply-outbox'
import type {
  JournalConnectorReplyExpect,
  JournalConnectorReplyOutcome,
  JournalConnectorReplyRow
} from '../../shared/agent-session/journal/journal-connector-reply'
import { agentTurnVerdict } from '../../shared/agent-status/lifecycle/agent-turn-outcome'
import {
  readAgentJournalTurn,
  readAgentJournalTurnOutcome
} from '../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import type { ConnectorFailure } from '../../shared/connectors/connector-cloud-contract'
import type { ReplyRecoveryChat } from './external-conversation-reply-recovery'
import { structuredAgentSessionTurnReply } from '../../shared/agent-session/requests/structured-agent-session-turn-reply'
import { DISPATCH_DOUBT_PROVIDER_EXITED } from '../native-chat/agent-session-journal/projection/journal-dispatch-doubt-reasons'
import { rejectedSendVerdict } from './external-conversation-failure'
import { readJournalTurnOpenerRows } from '../native-chat/agent-session-journal/items/journal-turn-opener-rows'
import { claimReportCut } from './external-conversation-report-claim'
import {
  heldAnswer,
  queuedSupersededConversations,
  supersededEmptyChecker
} from './external-conversation-reply-held-answer'

export { queuedSupersededConversations }

// What the journal proves about reply outbox rows: which cut a row is in, what its claim's
// continuation became, and the verdict a turn carries, derived ones included.

type Unfilled = JournalConnectorReplyRow

export type ReplyRecoveryVerdict = {
  outcome: JournalConnectorReplyOutcome
  failure?: ConnectorFailure
  prose?: string
  toolsRan?: true
}

const isLost = ({ dispatchState, recovered }: AgentJournalSubmission): boolean =>
  dispatchState === 'unknown' && recovered === true

// The machine lost track of the request across a restart: it may have finished.
export const UNCONFIRMED: ConnectorFailure = { category: 'unconfirmed' }

export const keyOf = (row: Unfilled) => ({ account: row.account, deliveryId: row.deliveryId })

// A write expects the row as it was read: open, owed by its cut, or held by its claim.
export const expectOf = (row: Unfilled): { expect?: JournalConnectorReplyExpect } =>
  row.claimMessageId !== undefined
    ? { expect: { claimMessageId: row.claimMessageId } }
    : row.cut
      ? { expect: { cutTurnId: row.cut.turnId } }
      : {}

// A turn's verdict, derived ones (interruption, unconfirmed) included.
export const turnVerdictOf = (turn: AgentJournalRenderItem) => {
  const lifecycle = readAgentJournalTurn(turn.body)
  return lifecycle
    ? agentTurnVerdict({ state: lifecycle.state, outcome: readAgentJournalTurnOutcome(lifecycle) })
    : null
}

/** The journal around the rows, and what it proves about each. */
export async function readReplyEvidence(
  journal: ConnectorReplyCutJournal,
  chat: Pick<ReplyRecoveryChat, 'journalReads'>,
  sessionId: string,
  rows: readonly Unfilled[],
  rejectionOf: (submission: AgentJournalSubmission) => { failure?: ConnectorFailure }
) {
  // From the rows' own sends (or the queued cards they carried, or the continuations that claimed
  // them) to the head, without tool output: the whole journal can be hundreds of MB.
  const reads = await chat.journalReads(sessionId)
  const { snapshot } = await reads.operationWindow({
    caller: 'reply-evidence',
    operationIds: [
      ...new Set(
        rows.flatMap((r) => (r.claimMessageId ? [r.messageId, r.claimMessageId] : r.messageId))
      )
    ],
    withoutToolOutput: true
  })
  const { openerIds } = await readJournalTurnOpenerRows(reads, snapshot.items)
  const openerIdOf = (id: string | undefined) => (id ? (openerIds.get(id) ?? id) : undefined)
  // A row's message by the stamp it carries: a queued card's handed-off message carries it too.
  // The newest: a send its card took back and a later run of that card both carry it.
  const messageOf = (row: Unfilled) =>
    snapshot.items.findLast(
      (item) =>
        item.body.kind === 'message' &&
        item.body.connectorDelivery?.account === row.account &&
        (item.body.connectorDelivery.deliveryId === row.deliveryId ||
          item.body.connectorDelivery.carried?.includes(row.deliveryId) === true)
    )
  // Messages sent together are one submission: its own delivery keys their one notice.
  const headOf = (row: Unfilled): string => {
    const body = messageOf(row)?.body
    return (body?.kind === 'message' && body.connectorDelivery?.deliveryId) || row.deliveryId
  }
  const claimMessageOf = ({ claimMessageId: claim }: Unfilled) =>
    claim === undefined
      ? undefined
      : snapshot.items.find((item) => item.itemId === agentJournalSubmissionKey(claim))
  const submissionByKey = (key: string | undefined) =>
    key === undefined
      ? undefined
      : snapshot.submissions.find(
          (candidate) => agentJournalSubmissionKey(candidate.clientMessageId) === key
        )
  const submissionOf = (row: Unfilled) => submissionByKey(messageOf(row)?.itemId)
  const turnRowOf = (cutTurnId: string) =>
    snapshot.items.findLast(
      (item) => readAgentJournalTurn(item.body)?.turnId === cutTurnId || item.itemId === cutTurnId
    )
  const turnOpenedBy = (messageId: string) => {
    const key = agentJournalSubmissionKey(messageId)
    const row = snapshot.items.findLast(
      (item) => openerIdOf(readAgentJournalTurn(item.body)?.userItemId) === key
    )
    const turn = row && readAgentJournalTurn(row.body)
    return row && turn ? { row, turnId: turn.turnId, verdict: turnVerdictOf(row) } : undefined
  }
  // Recovery and the next account can race to see the refusal. Both reread rows after this.
  const claims = new Map(
    rows.flatMap((row) =>
      row.cut?.kind === 'usage_limit' && row.claimMessageId
        ? [[row.claimMessageId, row.cut] as const]
        : []
    )
  )
  for (const [claim, cut] of claims) {
    const send = submissionByKey(agentJournalSubmissionKey(claim))
    if (
      send?.origin === 'host' &&
      send.dispatchState === 'rejected' &&
      !send.answeredInTurn &&
      agentJournalSubmissionProvenUnwritten(send) &&
      !turnOpenedBy(claim)
    ) {
      // If no further account takes the cut, its last refusal is why it stopped.
      await journal.recut(claim, cut, rejectionOf(send).failure)
    }
  }
  // Its turn's opener, a send answered into that turn, or the cut send itself; other open sends end on their own.
  const inCut = (row: Unfilled, cutTurnId: string): boolean => {
    const message = messageOf(row)
    const submission = submissionOf(row)
    const turnRow = turnRowOf(cutTurnId)
    const turn = turnRow && readAgentJournalTurn(turnRow.body)
    if (turnRow && turn) {
      return (
        (message !== undefined && openerIdOf(turn.userItemId) === message.itemId) ||
        submission?.answeredInTurn?.turnItemId === turnRow.itemId
      )
    }
    return submission?.clientMessageId === cutTurnId && !submission.answeredInTurn
  }
  // A turn cut's opener, or for a submission cut (a send no turn took yet) that send's own message.
  const cutOpener = (cutTurnId: string) => {
    const turn = readAgentJournalTurn(turnRowOf(cutTurnId)?.body)
    const opener = openerIdOf(turn?.userItemId) ?? agentJournalSubmissionKey(cutTurnId)
    return snapshot.items.find((item) => item.itemId === opener)
  }
  const cutVerdicts = new Map<string, ReturnType<typeof turnVerdictOf>>()
  const cutWords = new Map<string, string>()
  // A claimed row's end, read from the continuation that claimed it; null waits.
  const claimVerdict = (claimMessageId: string): ReplyRecoveryVerdict | null => {
    const turn = turnOpenedBy(claimMessageId)
    if (turn) {
      // A verdict fills through the turn's own fill; one cut again with no continuation is told.
      return turn.verdict === 'interruption' || turn.verdict === 'unconfirmed'
        ? { outcome: 'interrupted' }
        : null
    }
    const submission = submissionByKey(agentJournalSubmissionKey(claimMessageId))
    if (submission?.dispatchState === 'rejected') {
      return { outcome: 'failed', ...rejectionOf(submission) }
    }
    if (submission && isLost(submission)) {
      return { outcome: 'interrupted', failure: UNCONFIRMED }
    }
    return null
  }
  // A send its process died with is answered only if a cut names it. None will once a later send was
  // lost too (a cut names the newest) or a restart's "Continue." sent since was refused, with none open.
  const passedOver = (sent: AgentJournalSubmission): boolean => {
    if (!isLost(sent)) {
      return false
    }
    const later = snapshot.submissions.slice(snapshot.submissions.indexOf(sent) + 1)
    return (
      later.every(
        (next) =>
          isLost(next) || next.dispatchState === 'accepted' || next.dispatchState === 'rejected'
      ) &&
      later.some(
        (next) =>
          isLost(next) ||
          (next.dispatchState === 'rejected' &&
            next.submittedAt >= (sent.resolvedAt ?? Number.POSITIVE_INFINITY) &&
            isRestartContinue(next))
      )
    )
  }
  const isRestartContinue = ({ clientMessageId }: AgentJournalSubmission): boolean => {
    const key = agentJournalSubmissionKey(clientMessageId)
    const body = snapshot.items.find((item) => item.itemId === key)?.body
    return body?.kind === 'message' && body.origin === 'restart-continuation'
  }
  return {
    snapshot,
    messageOf,
    headOf,
    submissionOf,
    inCut,
    passedOver,
    // A cut whose "Continue." was refused before it was recorded: none will name a lost send any more.
    cutAlone: rows.some((row) => row.cut?.kind === 'restart' && row.claimMessageId === undefined),
    turnOpenedBy,
    cutOpener,
    claimVerdict,
    // Once per cut per read: every row a retry held names the same one.
    cutTurnVerdict: (cutTurnId: string) => {
      if (!cutVerdicts.has(cutTurnId)) {
        const row = turnRowOf(cutTurnId)
        cutVerdicts.set(cutTurnId, row ? turnVerdictOf(row) : null)
      }
      return cutVerdicts.get(cutTurnId) ?? null
    },
    // A held turn's newest words, before its last tool: its answer once no retry runs.
    cutTurnWords: (cutTurnId: string) => {
      if (!cutWords.has(cutTurnId)) {
        cutWords.set(cutTurnId, structuredAgentSessionTurnReply(snapshot.items, cutTurnId).prose)
      }
      return cutWords.get(cutTurnId) ?? ''
    },
    isSupersededEmpty: supersededEmptyChecker(snapshot, turnRowOf, openerIdOf, openerIds),
    // Only turns that could have answered a row still unfilled.
    turns: () => {
      // A row whose request is not in this journal starts at the continuation that claimed it.
      const placed = rows
        .map((row) => (messageOf(row) ?? claimMessageOf(row))?.sequence ?? 0)
        .filter((at) => at > 0)
      const since = placed.length > 0 ? Math.min(...placed) : Number.POSITIVE_INFINITY
      return snapshot.items.filter((i) => i.sequence >= since && readAgentJournalTurn(i.body))
    }
  }
}

/** A continuation about to be sent for a cut: the open rows that cut proves its own,
 *  and the rows an earlier continuation this cut cut again held, become the cut's; the claim names
 *  it and the deliveries it answers, oldest first (a chain keeps its first cut's). When no outbox
 *  row is owed, a cut report turn keeps its current non-home thread link via reportConversation. */
export async function claimCut(
  journal: ConnectorReplyCutJournal,
  chat: Pick<ReplyRecoveryChat, 'journalReads'>,
  sessionId: string,
  { failedTurnId, ...cut }: ConnectorClaimCut,
  rejectionOf: (submission: AgentJournalSubmission) => { failure?: ConnectorFailure },
  reportConversationOf?: (sessionId: string) => { source: string; externalId: string } | undefined
): Promise<AgentJournalConnectorClaim | undefined> {
  const rows = await journal.read(sessionId)
  const unfilled = rows.filter((row) => !row.fill)
  if (unfilled.length > 0) {
    const view = await readReplyEvidence(journal, chat, sessionId, unfilled, rejectionOf)
    // Match the latest opener, but keep the reply on the root through unwritten refusals.
    const latest = failedTurnId ?? cut.turnId
    const members = unfilled.filter(
      (row) => !row.cut && row.claimMessageId === undefined && view.inCut(row, latest)
    )
    if (members.length > 0) {
      await journal.cut({ keys: members.map(keyOf), cut })
    }
    // A claim is cut again when its continuation's turn is the cut, or, cut before any turn took it,
    // when the continuation is the cut send itself.
    for (const claim of new Set(unfilled.flatMap((row) => row.claimMessageId ?? []))) {
      const opened = view.turnOpenedBy(claim)
      if (claim === latest || opened?.turnId === latest || opened?.row.itemId === latest) {
        await journal.recut(claim, cut)
      }
    }
    const owed = (await journal.read(sessionId)).filter(
      (row) => !row.fill && row.cut?.turnId === cut.turnId && row.claimMessageId === undefined
    )
    if (owed.length > 0) {
      // A cut continuation's own claim names its deliveries in their order; later ones joined its turn.
      const opener = view.cutOpener(latest)?.body
      const chained = (opener?.kind === 'message' && opener.connectorClaim?.origin) || []
      const named = names(chained)
      const joined = owed
        .filter((row) => !named(row))
        .map((row) => ({ row, at: view.messageOf(row)?.sequence ?? Number.MAX_SAFE_INTEGER }))
        .sort((a, b) => a.at - b.at)
        .map(({ row }) => ({
          account: row.account,
          conversation: row.conversation,
          deliveryId: row.deliveryId,
          ...(row.directedSlack ? { directedSlack: [{ deliveryId: row.deliveryId }] } : {})
        }))
      const origin = [...chained, ...joined]
      return { cutTurnId: cut.turnId, cutKind: cut.kind, origin }
    }
  }
  const filledTurnIds = new Set(
    rows.flatMap((row) => (row.fill?.turnItemId ? [row.fill.turnItemId] : []))
  )
  return claimReportCut(chat, sessionId, cut, filledTurnIds, reportConversationOf)
}

const names = (stamps: readonly AgentJournalConnectorDelivery[]) => (row: Unfilled) =>
  stamps.some(
    (stamp) =>
      stamp.account === row.account &&
      (stamp.deliveryId === row.deliveryId || stamp.carried?.includes(row.deliveryId) === true)
  )

/** Each row by the journal's own evidence; nothing by position. cut / unresolved:
 *  the stamps of cut turns and of turns with no verdict yet; settled: this start's continuations
 *  of restart cuts settled. null leaves the row owed. */
export function rowVerdict(
  row: Unfilled,
  facts: {
    view: Awaited<ReturnType<typeof readReplyEvidence>>
    cut: readonly AgentJournalConnectorDelivery[]
    unresolved: readonly AgentJournalConnectorDelivery[]
    settled: boolean
    /** Usage-limit cuts whose scheduler will send no continue (disposition ended). */
    endedCuts: ReadonlySet<string>
    idle: boolean
    lastEnded: number
    /** When this host process started: a send accepted before it was cut off by a restart. */
    startedAt: number
    /** Conversations with a live open queued follow-up row in journal_connector_replies. */
    queuedConversations?: ReadonlySet<string>
    rejectionOf: (submission: AgentJournalSubmission) => { failure?: ConnectorFailure }
  }
): ReplyRecoveryVerdict | null {
  const {
    view,
    cut,
    unresolved,
    settled,
    endedCuts,
    idle,
    lastEnded,
    startedAt,
    queuedConversations,
    rejectionOf
  } = facts
  if (row.claimMessageId !== undefined) {
    const claimed = settled ? view.claimVerdict(row.claimMessageId) : null
    // A hidden retry refused before it ran: the held turn's own words answer, as if never asked.
    return claimed?.outcome === 'failed' && row.emptyRetried
      ? (heldAnswer(row, view, queuedConversations) ?? claimed)
      : claimed
  }
  if (row.cut?.kind === 'usage_limit') {
    // Its scheduler's to close: once no continue will come, it fails with the limit it hit.
    return endedCuts.has(row.cut.turnId)
      ? { outcome: 'failed', ...(row.cutFailure ? { failure: row.cutFailure } : {}) }
      : null
  }
  const held = heldAnswer(row, view, queuedConversations)
  if (held) {
    return held
  }
  if (row.cut) {
    return settled ? { outcome: 'interrupted' } : null
  }
  if (names(cut)(row)) {
    return settled ? { outcome: 'interrupted' } : null
  }
  if (names(unresolved)(row)) {
    return null
  }
  const submission = view.submissionOf(row)
  if (submission && !submission.answeredInTurn) {
    if (submission.dispatchState === 'rejected') {
      return rejectedSendVerdict(submission, rejectionOf)
    }
    if (isLost(submission) && submission.reason === DISPATCH_DOUBT_PROVIDER_EXITED) {
      return { outcome: 'interrupted' }
    }
    if (isLost(submission) && settled && view.cutAlone) {
      return { outcome: 'interrupted', failure: UNCONFIRMED }
    }
  }
  // Delivered, no turn proves it took it, and the chat is idle after a later turn ended or it was
  // passed over. Accepted before a restart: the machine lost track of it. Accepted in this process:
  // a send handed into a running turn (Claude records no steer), answered together with it. Still
  // queued: owed.
  const at = view.messageOf(row)?.sequence ?? 0
  const queued = submission?.handoverRecorded === true && submission.handedOverAt === undefined
  if (queued || !settled || !idle || at === 0) {
    return null
  }
  if (at >= lastEnded) {
    return submission && view.passedOver(submission)
      ? { outcome: 'interrupted', failure: UNCONFIRMED }
      : null
  }
  return (submission?.submittedAt ?? 0) < startedAt
    ? { outcome: 'interrupted', failure: UNCONFIRMED }
    : { outcome: 'unattributed' }
}
