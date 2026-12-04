// Find counts another bot's question or handoff as the chat shows it: without Orca's notes once the
// host confirms the request reached this chat, by the same rule the desktop and mobile rows use.
import {
  botRequestMailShownHere,
  type BotRequestMailHostReading
} from '../../../shared/agent-session/view/messages/bot-request-mail'
import type { JournalSqlFindReads } from '../agent-session-journal/journal-find-reads'

export function findBotRequestsAsShown(
  reads: JournalSqlFindReads,
  sessionId: string,
  /** What the host's record says of the message, as `bots.request.outcome` reads it. */
  readRequest: (messageId: string) => BotRequestMailHostReading | null
): JournalSqlFindReads {
  return {
    findRows: (after, signal) => reads.findRows(after, signal),
    findTexts: async (itemIds, foldedQuery, signal) => {
      const result = await reads.findTexts(itemIds, foldedQuery, signal)
      return {
        ...result,
        texts: result.texts.map(({ request, ...row }) => {
          if (
            !request ||
            !botRequestMailShownHere(request, readRequest(request.messageId), sessionId)
          ) {
            return row
          }
          const { itemId, revision } = row
          return 'text' in request
            ? { itemId, revision, text: request.text }
            : { itemId, revision, count: request.count }
        })
      }
    }
  }
}
