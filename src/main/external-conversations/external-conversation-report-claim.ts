import { agentJournalSubmissionKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalConnectorClaim } from '../../shared/agent-session/journal/agent-journal-bot-message-fields'
import type { JournalConnectorReplyCut } from '../../shared/agent-session/journal/journal-connector-reply'
import { readJournalTurnOpenerRows } from '../native-chat/agent-session-journal/journal-turn-opener-rows'
import {
  findLinkForSession,
  type ExternalConversationLinkStore
} from './external-conversation-links'
import type { ReplyRecoveryChat } from './external-conversation-reply-recovery'
import { readAgentJournalTurn } from '../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { turnOpenerOf } from './external-conversation-ended-turn'
import {
  claimsConversationReport,
  endedChatTurnOpener,
  endedChatTurnRow,
  isConversationReport,
  opensConversationOrigin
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
  if (turnRow && filledTurnIds.has(turnRow.itemId)) {
    return undefined
  }
  const opener =
    endedChatTurnOpener(openerRows, cut.turnId) ?? endedChatTurnOpener(openerRows, submissionItemId)
  const originTurnId = readAgentJournalTurn(turnRow?.body)?.originTurnItemId
  const originOpener = originTurnId
    ? (endedChatTurnOpener(openerRows, originTurnId) ??
      (await turnOpenerOf(chat, sessionId, originTurnId)))
    : null
  if (
    (!opener ||
      (!isConversationReport(opener.body) &&
        !claimsConversationReport(opener.body, conversation))) &&
    !opensConversationOrigin(originOpener?.body, conversation)
  ) {
    return undefined
  }
  return { cutTurnId: cut.turnId, cutKind: cut.kind, origin: [], reportConversation: conversation }
}
