// The structured host's journal reads and publications, for following a linked chat's live turn.
import type { ImStreamJournal } from '../im-stream/im-stream-delivery-turn'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'

export function larkStreamJournal(): ImStreamJournal | undefined {
  const host = getStructuredAgentSessionHost()
  if (!host) {
    return undefined
  }
  return {
    observeJournalPublications: (sessionId, observer) =>
      host.observeJournalPublications(sessionId, () => observer()),
    journalReads: (sessionId) => host.journalReads(sessionId)
  }
}
