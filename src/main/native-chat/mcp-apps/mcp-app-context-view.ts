import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import {
  type AgentJournalMcpApp,
  journalMcpApp,
  mcpAppLegacyRow
} from '../../../shared/native-chat/mcp-apps/native-chat-mcp-app'
import { getStructuredAgentSessionHost } from '../agent-session-wire/host/structured-agent-session-registry'

export type CurrentView = (
  sessionId: string,
  itemId: string,
  viewId?: string,
  legacyRow?: string
) => Promise<boolean>

export const currentView: CurrentView = async (sessionId, itemId, viewId, legacyRow) => {
  const host = getStructuredAgentSessionHost()
  if (!host) {
    throw new Error('No active host')
  }
  const item = await host.historyItem(sessionId, itemId)
  if (host !== getStructuredAgentSessionHost()) {
    throw new Error('The app host has changed.')
  }
  const app = item?.body.kind === 'tool-call' ? journalMcpApp(item.body) : undefined
  return (
    !!app &&
    app.viewId === viewId &&
    (viewId !== undefined || (!!item && legacyRow === mcpAppLegacyRow(item)))
  )
}

export function reconcileContextView(
  entry: {
    viewId?: string
    legacyRow?: string
    capture?: AgentJournalMcpApp & { sequence: number }
  },
  row: AgentJournalRenderItem | undefined
): boolean {
  const saved = entry.capture
  const app = row?.body.kind === 'tool-call' ? journalMcpApp(row.body) : undefined
  if (app?.viewId && entry.viewId === app.viewId && !app.cancelled) {
    return true
  }
  if (
    saved &&
    row &&
    saved.sequence === row.sequence &&
    app &&
    !app.viewId &&
    !app.cancelled &&
    !app.previewState &&
    saved.snapshotPath === app.snapshotPath &&
    saved.documentPath === app.documentPath &&
    saved.server === app.server &&
    saved.tool === app.tool &&
    saved.resourceUri === app.resourceUri
  ) {
    entry.legacyRow = mcpAppLegacyRow(row)
    return true
  }
  return false
}
