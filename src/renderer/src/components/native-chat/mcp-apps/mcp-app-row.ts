import type { AgentJournalRenderItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import { mcpAppLegacyRow } from '../../../../../shared/native-chat/mcp-apps/native-chat-mcp-app'

export type McpAppRow = {
  target: RuntimeClientTarget
  sessionId: string
  itemId: string
  legacyRow?: string
  viewId?: string
  revision?: string
  tabId?: string
}

// Older hosts expose the row generation through item detail, outside the document reply.
export async function verifyLegacyRow(
  row: McpAppRow,
  options: Parameters<typeof callStructuredAgentSession>[3]
) {
  const { item } = await callStructuredAgentSession<{ item: AgentJournalRenderItem | null }>(
    row.target,
    'agentSession.item',
    { sessionId: row.sessionId, itemId: row.itemId },
    options
  )
  const app = item?.body.kind === 'tool-call' && !item.body.mcpAppView && item.body.mcpApp
  if (
    !item ||
    item.itemId !== row.itemId ||
    !app ||
    app.viewId ||
    mcpAppLegacyRow(item) !== row.legacyRow
  ) {
    throw new Error('The app row has changed.')
  }
  return JSON.stringify([app.server, app.tool, app.resourceUri, app.documentPath, app.snapshotPath])
}
