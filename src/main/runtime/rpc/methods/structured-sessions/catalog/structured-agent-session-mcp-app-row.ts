import {
  mcpAppLegacyRow,
  journalMcpApp,
  type AgentJournalMcpApp
} from '../../../../../../shared/native-chat/mcp-apps/native-chat-mcp-app'
import type { StructuredAgentSessionMcpApps } from '../../../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { resolveMcpAppCompletion } from '../../../../../native-chat/mcp-apps/mcp-app-previews'
import { hasSuccessfulMcpAppResult } from '../../../../../native-chat/mcp-apps/mcp-app-snapshot'
import type { RpcContext } from '../../../core'
import {
  requireInstalledStructuredHost,
  requireStructuredSessionHost
} from '../creation/structured-agent-session-gate'
import { guardMcpAppAction } from '../../../../../native-chat/mcp-apps/mcp-app-action-guard'

export async function guardAppRequest(
  ctx: RpcContext,
  sessionId: string,
  itemId: string,
  viewId: string | undefined
) {
  const host = await requireInstalledStructuredHost(ctx, sessionId)
  const action = guardMcpAppAction(sessionId, itemId, viewId)
  return {
    ...action,
    check() {
      action.check()
      if (host !== requireStructuredSessionHost(ctx, sessionId)) {
        throw new Error('The chat host has changed.')
      }
      return host
    }
  }
}

export const notAnApp = (): never => {
  throw new Error('This tool call has no app.')
}

export async function capturedApp(ctx: RpcContext, sessionId: string, itemId: string) {
  const host = await requireInstalledStructuredHost(ctx, sessionId, true)
  const item = await host.historyItem(sessionId, itemId)
  if (item?.body.kind !== 'tool-call') {
    return undefined
  }
  const app = journalMcpApp(item.body)
  return (
    app && {
      ...app,
      // Hosts predating receipts can dispatch from mcpApp, even when it has a view ID.
      toolsDisabled: item.body.mcpApp !== undefined || !item.body.mcpAppView?.viewId,
      sequence: item.sequence,
      legacyRow: app.viewId ? undefined : mcpAppLegacyRow(item)
    }
  )
}

export async function appOfRow(
  ctx: RpcContext,
  sessionId: string,
  itemId: string,
  viewId: string | undefined
): Promise<
  (AgentJournalMcpApp & { sequence: number; legacyRow?: string; toolsDisabled: boolean }) | null
> {
  const app = await capturedApp(ctx, sessionId, itemId)
  // Codex reuses item IDs. Never carry an approval or context across two views.
  return app && app.viewId === viewId ? app : null
}

export async function actionableApp(
  ctx: RpcContext,
  sessionId: string,
  itemId: string,
  viewId: string | undefined,
  displayedRow: string | undefined,
  operation: 'resource' | 'action' = 'action'
) {
  const captured = (await appOfRow(ctx, sessionId, itemId, viewId)) ?? notAnApp()
  if (displayedRow !== undefined && displayedRow !== captured.legacyRow) {
    return notAnApp()
  }
  const app = await resolveMcpAppCompletion(captured)
  if (
    app.previewState ||
    app.cancelled ||
    !(await hasSuccessfulMcpAppResult(
      app,
      { sessionId, itemId, legacyRow: captured.legacyRow },
      operation
    ))
  ) {
    throw new Error('App actions require a successful tool result.')
  }
  const agent = await agentOf(ctx, sessionId)
  return {
    app,
    agent,
    toolsDisabled: captured.toolsDisabled,
    capture: captured.viewId ? undefined : captured,
    legacyRow: captured.legacyRow
  }
}

async function agentOf(ctx: RpcContext, sessionId: string): Promise<StructuredAgentSessionMcpApps> {
  const host = await requireInstalledStructuredHost(ctx, sessionId)
  const saved = host.deps.store.getRecord(sessionId)
  const apps = saved && host.deps.agents.registration(saved.provider)?.adapter.mcpApps
  if (!apps) {
    throw new Error('This agent cannot answer app requests.')
  }
  return apps
}
