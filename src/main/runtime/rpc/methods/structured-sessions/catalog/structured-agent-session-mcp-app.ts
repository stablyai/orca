// An MCP App's document and requests; its server comes from the journal row the host captured, never the client.

import {
  mcpAppLegacyRow,
  journalMcpApp,
  type AgentJournalMcpApp
} from '../../../../../../shared/native-chat/mcp-apps/native-chat-mcp-app'
import {
  AgentSessionMcpAppCallToolParams,
  AgentSessionMcpAppDocumentParams,
  AgentSessionMcpAppModelContextParams,
  AgentSessionMcpAppReadResourceParams,
  type AgentSessionMcpAppCallToolResult,
  type AgentSessionMcpAppDocumentResult,
  type AgentSessionMcpAppModelContextResult,
  type AgentSessionMcpAppReadResourceResult,
  type AgentSessionMcpAppRequestResult
} from '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-mcp-app-params'
import type { StructuredAgentSessionMcpApps } from '../../../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { guardMcpAppAction } from '../../../../../native-chat/mcp-apps/mcp-app-action-guard'
import { readMcpAppSnapshot } from '../../../../../native-chat/mcp-apps/mcp-app-snapshot'
import { McpAppConfirmationRequired } from '../../../../../native-chat/mcp-apps/mcp-app-confirmation'
import {
  inspectMcpAppModelContext,
  MCP_APP_MODEL_CONTEXT_MAX_BYTES,
  setMcpAppModelContext
} from '../../../../../native-chat/mcp-apps/mcp-app-model-context'
import { defineMethod, type RpcContext } from '../../../core'
import {
  requireInstalledStructuredHost,
  requireStructuredSessionHost
} from '../creation/structured-agent-session-gate'

async function capturedApp(ctx: RpcContext, sessionId: string, itemId: string) {
  const host = await requireInstalledStructuredHost(ctx, sessionId, true)
  const item = await host.historyItem(sessionId, itemId)
  if (item?.body.kind !== 'tool-call') {
    return undefined
  }
  const app = journalMcpApp(item.body)
  return app && { ...app, sequence: item.sequence, legacyRow: mcpAppLegacyRow(item) }
}

async function appOfRow(
  ctx: RpcContext,
  sessionId: string,
  itemId: string
): Promise<(AgentJournalMcpApp & { sequence: number; legacyRow: string }) | null> {
  const app = await capturedApp(ctx, sessionId, itemId)
  // Codex reuses item IDs. Never carry an approval or context across two views.
  return app && app.viewId === undefined && !app.previewState && !app.cancelled ? app : null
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

async function answer<T>(
  run: () => Promise<T>
): Promise<
  | AgentSessionMcpAppRequestResult<T>
  | Extract<AgentSessionMcpAppCallToolResult, { confirm: unknown }>
> {
  try {
    return { ok: true, value: await run() }
  } catch (error) {
    if (error instanceof McpAppConfirmationRequired) {
      return { ok: false, message: error.message, confirm: { tool: error.tool } }
    }
    return { ok: false, message: error instanceof Error ? error.message : String(error) }
  }
}

const notAnApp = (): never => {
  throw new Error('This tool call has no app.')
}

export const STRUCTURED_AGENT_SESSION_MCP_APP_METHODS = [
  // A chat's viewers see its rows, not the apps' inputs and raw results, which a row bounds.
  defineMethod({
    name: 'agentSession.mcpAppDocument',
    permission: 'workspace',
    share: 'not-shared',
    params: AgentSessionMcpAppDocumentParams,
    handler: async (
      { sessionId, itemId, legacyRow },
      ctx
    ): Promise<AgentSessionMcpAppDocumentResult> => {
      const app = await capturedApp(ctx, sessionId, itemId)
      if (app?.viewId || app?.previewState || app?.cancelled) {
        return {
          ok: true,
          snapshot: {
            html: '<p>Update Orca on this device to open this interactive app. The tool output remains in the chat.</p>',
            input: null,
            result: { content: [] }
          }
        }
      }
      if (!app || (legacyRow !== undefined && app.legacyRow !== legacyRow)) {
        return { ok: false, reason: 'not-an-app' }
      }
      const snapshot = await readMcpAppSnapshot(app)
      return snapshot
        ? { ok: true, snapshot, legacyRow: app.legacyRow }
        : { ok: false, reason: 'gone' }
    }
  }),
  // Calls spend the person's MCP credentials, so only their own clients make them.
  defineMethod({
    name: 'agentSession.mcpAppCallTool',
    permission: 'workspace',
    share: 'not-shared',
    params: AgentSessionMcpAppCallToolParams,
    handler: ({ sessionId, itemId, legacyRow, name, arguments: args, confirmed }, ctx) =>
      answer(async () => {
        using action = guardMcpAppAction(sessionId, itemId, undefined)
        const app = (await appOfRow(ctx, sessionId, itemId)) ?? notAnApp()
        if (legacyRow !== undefined && app.legacyRow !== legacyRow) {
          return notAnApp()
        }
        const agent = await agentOf(ctx, sessionId)
        action.check()
        return agent.callTool(sessionId, {
          server: app.server,
          tool: name,
          arguments: args,
          ...(confirmed ? { confirmed } : {})
        })
      }) satisfies Promise<AgentSessionMcpAppCallToolResult>
  }),
  defineMethod({
    name: 'agentSession.mcpAppSetModelContext',
    permission: 'workspace',
    share: 'not-shared',
    params: AgentSessionMcpAppModelContextParams,
    handler: (
      { sessionId, itemId, legacyRow, content, structuredContent, inspect, removeIf },
      ctx
    ) =>
      answer(async () => {
        using action = guardMcpAppAction(sessionId, itemId, undefined)
        const app = (await appOfRow(ctx, sessionId, itemId)) ?? notAnApp()
        action.check()
        // Pre-inspection clients can only write and do not send a row generation.
        if (
          (inspect || removeIf !== undefined || legacyRow !== undefined) &&
          legacyRow !== app.legacyRow
        ) {
          throw new Error('This app view has changed.')
        }
        if (inspect || removeIf !== undefined) {
          requireStructuredSessionHost(ctx, sessionId)
          return inspectMcpAppModelContext(sessionId, itemId, removeIf, app.legacyRow)
        }
        const text = [
          ...(content ?? []).map((block) => block.text),
          ...(structuredContent ? [JSON.stringify(structuredContent)] : [])
        ].join('\n')
        if (Buffer.byteLength(text, 'utf8') > MCP_APP_MODEL_CONTEXT_MAX_BYTES) {
          throw new Error('The context is too large for the agent.')
        }
        // Only agents that answer app requests carry the context into their turns.
        await agentOf(ctx, sessionId)
        const current = await appOfRow(ctx, sessionId, itemId)
        action.check()
        if (current?.legacyRow !== app.legacyRow) {
          return notAnApp()
        }
        requireStructuredSessionHost(ctx, sessionId)
        setMcpAppModelContext(sessionId, {
          itemId,
          legacyRow: app.legacyRow,
          capture: app,
          server: app.server,
          tool: app.tool,
          text
        })
        return null
      }) satisfies Promise<AgentSessionMcpAppModelContextResult>
  }),
  defineMethod({
    name: 'agentSession.mcpAppReadResource',
    permission: 'workspace',
    share: 'not-shared',
    params: AgentSessionMcpAppReadResourceParams,
    handler: ({ sessionId, itemId, legacyRow, uri }, ctx) =>
      answer(async () => {
        using action = guardMcpAppAction(sessionId, itemId, undefined)
        const app = (await appOfRow(ctx, sessionId, itemId)) ?? notAnApp()
        if (legacyRow !== undefined && app.legacyRow !== legacyRow) {
          return notAnApp()
        }
        const agent = await agentOf(ctx, sessionId)
        action.check()
        return agent.readResource(sessionId, { server: app.server, uri })
      }) satisfies Promise<AgentSessionMcpAppReadResourceResult>
  })
]
