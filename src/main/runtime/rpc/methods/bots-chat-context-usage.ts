import { selectStructuredAgentContextUsage } from '#shared/agent-session/conversation-context/structured-agent-session-context-usage'
import { journalSqlReads } from '../../../native-chat/agent-session-journal/journal-sql-reads'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { BotChatRow } from '#shared/bots/chats/bot-chat-row'
import {
  readAgentSessionRecordStore,
  resolveLineageRunningSession
} from '../../orchestration/addressing/session-lineage/structured-session-lineage'

// Read just the asking chat's current journal, even when /clear kept its old address.
export async function addCallingChatContextUsage(chats: BotChatRow[]): Promise<void> {
  const self = chats.find((chat) => chat.self && !chat.closed)
  const host = getStructuredAgentSessionHost()
  if (!self || !host) {
    return
  }
  const running = resolveLineageRunningSession(readAgentSessionRecordStore(), self.id)
  if (
    running.kind !== 'here' ||
    !host.deps.agents.capabilities(running.record.provider)?.contextUsage
  ) {
    return
  }
  const { sessionId } = running
  // A turn can flush this reading and drop it from memory while the journal read is in flight.
  const live = host.reads.liveContextUsage(sessionId)
  const saved = await journalSqlReads(host.deps.journalDatabase.readers, sessionId)
    .optionsContext(live?.used?.kind === 'estimate' ? true : 'percentage')
    .catch(() => undefined)
  const usage = selectStructuredAgentContextUsage([], saved?.contextUsage, 0, live)
  if (usage) {
    self.contextUsedPercent = usage.percentage
  }
}
