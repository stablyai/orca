import type { AgentSessionHistoryRequest } from '#shared/agent-session/agent-session-wire'
import type { BotChatRow } from '#shared/bots/chats/bot-chat-row'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { portableMessages, portableText, type MigrationBundle } from './migration-bundle'

export async function exportChat(
  host: Pick<StructuredAgentSessionHost, 'history'>,
  row: BotChatRow
): Promise<MigrationBundle['chats'][number]> {
  if (row.homeOf && row.homeOf !== 'owner') {
    throw new Error('Cannot move a teammate’s chat.')
  }
  const pages: ReturnType<typeof portableMessages>[] = []
  let request: AgentSessionHistoryRequest = { sessionId: row.id, direction: 'tail' }
  let head: string | undefined
  let bytes = 0
  const seen = new Set<string>()
  while (true) {
    const result = await host.history(request)
    if (!result.ok) {
      throw new Error('Chat history unavailable.')
    }
    const { page } = result
    const current = JSON.stringify(page.liveCursor)
    if (
      !current ||
      page.sessionId !== row.id ||
      (head && current !== head) ||
      page.queuedMessages?.length
    ) {
      throw new Error('Chat changed or has queued messages.')
    }
    head = current
    const batch = portableMessages(page.items)
    bytes += Buffer.byteLength(JSON.stringify(batch))
    if (bytes > 8 * 1024 * 1024) {
      throw new Error('Chat too large to move.')
    }
    pages.push(batch)
    if (!page.hasOlder) {
      break
    }
    const cursor = page.window.oldest
    if (!cursor || seen.has(JSON.stringify(cursor))) {
      throw new Error('Incomplete history.')
    }
    seen.add(JSON.stringify(cursor))
    request = { sessionId: row.id, direction: 'before', cursor }
  }
  return {
    id: row.id,
    title: portableText(row.title ?? ''),
    summary: portableText(row.lastSaid ?? row.lastAsked ?? ''),
    messages: pages.toReversed().flat()
  }
}
