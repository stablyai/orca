import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalConnectorClaim } from '../../shared/agent-session/journal/agent-journal-bot-message-fields'
import type {
  JournalConnectorReplyCut,
  JournalConnectorReplyRow
} from '../../shared/agent-session/journal/journal-connector-reply'
import type { ConnectorFailure } from '../../shared/connectors/connector-cloud-contract'
import type { ConnectorReplyCutJournal } from '../connector-cloud/connector-reply-outbox'
import type { ReplyRecoveryChat } from './external-conversation-reply-recovery'
import { keyOf, names, readReplyEvidence } from './external-conversation-reply-evidence'
import { claimReportCut } from './external-conversation-report-claim'

type Unfilled = JournalConnectorReplyRow

/** A continuation about to be sent for a cut (Phase 1 §1.4): the open rows that cut proves its own,
 *  and the rows an earlier continuation this cut cut again held, become the cut's; the claim names
 *  it and the deliveries it answers, oldest first (a chain keeps its first cut's). When no outbox
 *  row is owed, a cut report turn keeps its current non-home thread link via reportConversation. */
export async function claimCut(
  journal: ConnectorReplyCutJournal,
  chat: Pick<ReplyRecoveryChat, 'journalReads'>,
  sessionId: string,
  cut: JournalConnectorReplyCut,
  rejectionOf: (submission: AgentJournalSubmission) => { failure?: ConnectorFailure },
  reportConversationOf?: (sessionId: string) => { source: string; externalId: string } | undefined
): Promise<AgentJournalConnectorClaim | undefined> {
  const rows = await journal.read(sessionId)
  const unfilled = rows.filter((row) => !row.fill)
  const claim =
    unfilled.length > 0
      ? await claimOwed(journal, chat, sessionId, cut, rejectionOf, unfilled)
      : undefined
  if (claim) {
    return claim
  }
  const filledTurnIds = new Set(
    rows.flatMap((row) => (row.fill?.turnItemId ? [row.fill.turnItemId] : []))
  )
  return claimReportCut(chat, sessionId, cut, filledTurnIds, reportConversationOf)
}

/** The rows the cut owes, claimed; none owed: none. */
async function claimOwed(
  journal: ConnectorReplyCutJournal,
  chat: Pick<ReplyRecoveryChat, 'journalReads'>,
  sessionId: string,
  cut: JournalConnectorReplyCut,
  rejectionOf: (submission: AgentJournalSubmission) => { failure?: ConnectorFailure },
  unfilled: readonly Unfilled[]
): Promise<AgentJournalConnectorClaim | undefined> {
  const view = await readReplyEvidence(chat, sessionId, unfilled, rejectionOf)
  const members = unfilled.filter(
    (row) => !row.cut && row.claimMessageId === undefined && view.inCut(row, cut.turnId)
  )
  if (members.length > 0) {
    await journal.cut({ keys: members.map(keyOf), cut })
  }
  // A claim is cut again when its continuation's turn is the cut (named by its provider turn id or
  // its journal item id, as a usage-limit continue names it), or, cut before any turn took it,
  // when the continuation is the cut send itself (A6).
  for (const claim of new Set(unfilled.flatMap((row) => row.claimMessageId ?? []))) {
    const opened = view.turnOpenedBy(claim)
    if (
      claim === cut.turnId ||
      opened?.turnId === cut.turnId ||
      opened?.row.itemId === cut.turnId
    ) {
      await journal.recut(claim, cut)
    }
  }
  const owed = (await journal.read(sessionId)).filter(
    (row) => !row.fill && row.cut?.turnId === cut.turnId && row.claimMessageId === undefined
  )
  if (owed.length === 0) {
    return undefined
  }
  // A cut continuation's own claim already names its deliveries in their order, so it leads
  // unchanged; a row the cut owes that it does not name (a steer into its turn) follows, oldest
  // first: by its message, then its place in that message's stamp (its own delivery heads the ones
  // it carries), then its key, so the head never depends on the read's order.
  const chained = view.cutOpener(cut.turnId)
  const chainedClaim = chained?.body.kind === 'message' ? chained.body.connectorClaim : undefined
  const kept = chainedClaim?.origin ?? []
  const added = owed
    .filter((row) => !names(kept)(row))
    .map((row) => ({ row, at: admittedAt(view.messageOf(row), row) }))
    .sort(
      (a, b) =>
        a.at[0] - b.at[0] ||
        a.at[1] - b.at[1] ||
        compareText(a.row.account, b.row.account) ||
        compareText(a.row.deliveryId, b.row.deliveryId)
    )
    .map(({ row }) => ({
      account: row.account,
      conversation: row.conversation,
      deliveryId: row.deliveryId,
      ...(row.directedSlack ? { directedSlack: [{ deliveryId: row.deliveryId }] } : {})
    }))
  return {
    cutTurnId: cut.turnId,
    cutKind: cut.kind,
    origin: [...kept, ...added],
    ...(chainedClaim?.emptyRetried ? { emptyRetried: chainedClaim.emptyRetried } : {})
  }
}

const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

// Where a row's delivery was admitted: its message's sequence, then its place in that message's
// stamp. A row with no message read sorts last.
const admittedAt = (
  message: AgentJournalRenderItem | undefined,
  row: Unfilled
): readonly [number, number] => {
  const stamp = message?.body.kind === 'message' ? message.body.connectorDelivery : undefined
  if (!message || !stamp) {
    return [Number.MAX_SAFE_INTEGER, 0]
  }
  return [
    message.sequence,
    stamp.deliveryId === row.deliveryId ? 0 : 1 + (stamp.carried?.indexOf(row.deliveryId) ?? 0)
  ]
}
