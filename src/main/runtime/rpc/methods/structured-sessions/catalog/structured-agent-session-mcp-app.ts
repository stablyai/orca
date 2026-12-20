// An MCP App's document and requests; its server comes from the journal row the host captured, never the client.

import type { AgentJournalMcpApp } from '../../../../../../shared/native-chat/mcp-apps/native-chat-mcp-app'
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
import {
  readMcpAppLinkTarget,
  readMcpAppSnapshot
} from '../../../../../native-chat/mcp-apps/mcp-app-snapshot'
import { McpAppConfirmationRequired } from '../../../../../native-chat/mcp-apps/mcp-app-confirmation'
import {
  MCP_APP_MODEL_CONTEXT_MAX_BYTES,
  setMcpAppModelContext
} from '../../../../../native-chat/mcp-apps/mcp-app-model-context'
import { defineMethod, type RpcContext } from '../../../core'
import { requireInstalledStructuredHost } from '../creation/structured-agent-session-gate'

async function toolOfRow(ctx: RpcContext, sessionId: string, itemId: string) {
  const host = await requireInstalledStructuredHost(ctx, sessionId, true)
  const item = await host.historyItem(sessionId, itemId)
  return item?.body.kind === 'tool-call' ? item.body : null
}

async function appOfRow(
  ctx: RpcContext,
  sessionId: string,
  itemId: string
): Promise<AgentJournalMcpApp | null> {
  return (await toolOfRow(ctx, sessionId, itemId))?.mcpApp ?? null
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
    handler: async ({ sessionId, itemId }, ctx): Promise<AgentSessionMcpAppDocumentResult> => {
      const app = await appOfRow(ctx, sessionId, itemId)
      if (!app) {
        return { ok: false, reason: 'not-an-app' }
      }
      const snapshot = await readMcpAppSnapshot(app)
      return snapshot ? { ok: true, snapshot } : { ok: false, reason: 'gone' }
    }
  }),
  // Calls spend the person's MCP credentials, so only their own clients make them.
  defineMethod({
    name: 'agentSession.mcpAppCallTool',
    permission: 'workspace',
    share: 'not-shared',
    params: AgentSessionMcpAppCallToolParams,
    handler: ({ sessionId, itemId, name, arguments: args, confirmed }, ctx) =>
      answer(async () => {
        const app = (await appOfRow(ctx, sessionId, itemId)) ?? notAnApp()
        return (await agentOf(ctx, sessionId)).callTool(sessionId, {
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
    handler: ({ sessionId, itemId, content, structuredContent }, ctx) =>
      answer(async () => {
        const app = (await appOfRow(ctx, sessionId, itemId)) ?? notAnApp()
        const text = [
          ...(content ?? []).map((block) => block.text),
          ...(structuredContent ? [JSON.stringify(structuredContent)] : [])
        ].join('\n')
        if (Buffer.byteLength(text, 'utf8') > MCP_APP_MODEL_CONTEXT_MAX_BYTES) {
          throw new Error('The context is too large for the agent.')
        }
        // Only agents that answer app requests carry the context into their turns.
        await agentOf(ctx, sessionId)
        setMcpAppModelContext(sessionId, { itemId, server: app.server, tool: app.tool, text })
        return null
      }) satisfies Promise<AgentSessionMcpAppModelContextResult>
  }),
  defineMethod({
    name: 'agentSession.mcpAppReadResource',
    permission: 'workspace',
    share: 'not-shared',
    params: AgentSessionMcpAppReadResourceParams,
    handler: ({ sessionId, itemId, ...read }, ctx) =>
      answer(async () => {
        const row = await toolOfRow(ctx, sessionId, itemId)
        const agent = await agentOf(ctx, sessionId)
        if ('resourceLinkId' in read) {
          const id = read.resourceLinkId
          if (!row?.mcpResourceLinks?.some((link) => link.id === id) || !agent.readResourceLink) {
            throw new Error('This tool call did not offer that resource link.')
          }
          return agent.readResourceLink(sessionId, id)
        }
        const app = row?.mcpApp ?? notAnApp()
        const { uri } = read
        const hostedTarget = await readMcpAppLinkTarget(app, uri)
        return agent.readResource(sessionId, {
          server: app.server,
          uri,
          ...(hostedTarget ? { hostedTarget } : {})
        })
      }) satisfies Promise<AgentSessionMcpAppReadResourceResult>
  })
]
