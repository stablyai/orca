import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalConnectorClaim } from '#shared/agent-session/journal/agent-journal-bot-message-fields'
import type { JournalConnectorReplyCut } from '#shared/agent-session/journal/journal-connector-reply'
import { journalTurnAnsweredMessages } from '#shared/agent-session/journal/journal-turn-answered-messages'
import { readJournalTurnOpenerRows } from '../native-chat/agent-session-journal/items/journal-turn-opener-rows'
import {
  findLinkForSession,
  type ExternalConversationLinkStore
} from './external-conversation-links'
import type { ReplyRecoveryChat } from './external-conversation-reply-recovery'
import {
  claimsConversationReport,
  endedChatTurnOpener,
  endedChatTurnRow,
  isConversationReport,
  openerAnswerDeliveryId
} from './external-conversation-turn-opener'

/** The chat's current non-home connector thread link, for continuing a cut report turn. */
export function reportConversationFor(
  store: ExternalConversationLinkStore,
  sessionId: string
): { source: string; externalId: string } | undefined {
  const link = findLinkForSession(store, sessionId)?.link
  return link && link.bot?.kind !== 'bot-chat'
    ? { source: link.source, externalId: link.externalId }
    : undefined
}

/** When a cut turn has no unfilled reply-outbox rows, propagate its report thread link if its
 *  opener was a conversation report (or a prior report continuation) for the current non-home link. */
export async function claimReportCut(
  chat: Pick<ReplyRecoveryChat, 'journalReads'>,
  sessionId: string,
  cut: JournalConnectorReplyCut,
  filledTurnIds: ReadonlySet<string>,
  reportConversationOf?: (sessionId: string) => { source: string; externalId: string } | undefined
): Promise<AgentJournalConnectorClaim | undefined> {
  if (filledTurnIds.has(cut.turnId)) {
    return undefined
  }
  const conversation = reportConversationOf?.(sessionId)
  if (!conversation) {
    return undefined
  }
  const reads = await chat.journalReads(sessionId).catch(() => null)
  const submissionItemId = agentJournalSubmissionKey(cut.turnId)
  const window = await reads
    ?.operationWindow({
      caller: 'report-claim',
      turnIds: [cut.turnId],
      itemIds: [cut.turnId, submissionItemId],
      anchorsOnly: true,
      withoutToolOutput: true,
      turnShape: true
    })
    .catch(() => null)
  const openerRows =
    reads && window
      ? await readJournalTurnOpenerRows(reads, window.snapshot.items).catch(() => null)
      : null
  if (!window || !openerRows) {
    return undefined
  }
  const turnRow = endedChatTurnRow(window.snapshot.items, cut.turnId)
  const opener =
    endedChatTurnOpener(openerRows, cut.turnId) ?? endedChatTurnOpener(openerRows, submissionItemId)
  if (
    !opener ||
    (turnRow && filledTurnIds.has(turnRow.itemId)) ||
    (!isConversationReport(opener.body) && !claimsConversationReport(opener.body, conversation))
  ) {
    return undefined
  }
  const steered =
    turnRow !== undefined &&
    journalTurnAnsweredMessages(window.snapshot, opener, turnRow.itemId).length > 1
  const reportAnswerDeliveryId = steered
    ? undefined
    : openerAnswerDeliveryId(opener.body, conversation)
  return {
    cutTurnId: cut.turnId,
    cutKind: cut.kind,
    origin: [],
    reportConversation: conversation,
    ...(reportAnswerDeliveryId ? { reportAnswerDeliveryId } : {})
  }
}
