// An MCP App's document and requests; its server comes from the journal row the host captured, never the client.

import { BoundedMap } from '../../../../../../shared/collections/bounded-map'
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
import { mcpAppDocumentPage } from '../../../../../../shared/native-chat/mcp-apps/mcp-app-document-pages'
import { guardMcpAppAction } from '../../../../../native-chat/mcp-apps/mcp-app-action-guard'
import { resolveMcpAppCompletion } from '../../../../../native-chat/mcp-apps/mcp-app-previews'
import {
  hasSuccessfulMcpAppResult,
  readMcpAppSnapshot
} from '../../../../../native-chat/mcp-apps/mcp-app-snapshot'
import {
  acknowledgeMcpAppCall,
  runMcpAppCall,
  McpAppToolOutcomeUnknown
} from '../../../../../native-chat/mcp-apps/mcp-app-tool-outcome'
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
  return (
    app && {
      ...app,
      legacyRow: app.viewId ? undefined : mcpAppLegacyRow(item)
    }
  )
}

async function appOfRow(
  ctx: RpcContext,
  sessionId: string,
  itemId: string,
  viewId: string | undefined
): Promise<(AgentJournalMcpApp & { legacyRow?: string }) | null> {
  const app = await capturedApp(ctx, sessionId, itemId)
  // Codex reuses item IDs. Never carry an approval or context across two views.
  return app && app.viewId === viewId ? app : null
}

async function actionableApp(
  ctx: RpcContext,
  sessionId: string,
  itemId: string,
  viewId: string | undefined,
  displayedRow: string | undefined,
  resource = false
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
      resource ? { sessionId, itemId, legacyRow: captured.legacyRow } : undefined
    ))
  ) {
    throw new Error('App actions require a successful tool result.')
  }
  const agent = await agentOf(ctx, sessionId)
  return { app, agent, legacyRow: captured.legacyRow }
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
  AgentSessionMcpAppRequestResult<T> | Extract<AgentSessionMcpAppCallToolResult, { ok: false }>
> {
  try {
    return { ok: true, value: await run() }
  } catch (error) {
    if (error instanceof McpAppToolOutcomeUnknown) {
      return {
        ok: false,
        message: error.message,
        unknownOutcome: true,
        ...(error.previousTool && { previousTool: error.previousTool }),
        ...(error.receipt && { receipt: error.receipt })
      }
    }
    if (error instanceof McpAppConfirmationRequired) {
      return { ok: false, message: error.message, confirm: { tool: error.tool } }
    }
    return { ok: false, message: error instanceof Error ? error.message : String(error) }
  }
}

const notAnApp = (): never => {
  throw new Error('This tool call has no app.')
}

// Only HTML is needed beyond page one. Retain at most four bounded documents, never tool data.
const pagedHtml = new BoundedMap<string, string>({
  maxEntries: 4,
  maxBytes: 16 * 1024 * 1024,
  sizeOf: (html) => html.length * 2
})

export const STRUCTURED_AGENT_SESSION_MCP_APP_METHODS = [
  // A chat's viewers see its rows, not the apps' inputs and raw results, which a row bounds.
  defineMethod({
    name: 'agentSession.mcpAppDocument',
    permission: 'workspace',
    share: 'not-shared',
    params: AgentSessionMcpAppDocumentParams,
    handler: async (
      { sessionId, itemId, viewId, legacyRow, htmlOffset, revision, checkPreview },
      ctx
    ): Promise<AgentSessionMcpAppDocumentResult> => {
      const app = await capturedApp(ctx, sessionId, itemId)
      // A row-only reader can render a static upgrade notice, never the replacement's data.
      if (
        app?.viewId &&
        viewId === undefined &&
        revision === undefined &&
        htmlOffset === undefined &&
        !checkPreview
      ) {
        return {
          ok: true,
          snapshot: {
            html: '<p>Update Orca on this device to open this interactive app. The tool output remains in the chat.</p>',
            input: null,
            result: { content: [] }
          }
        }
      }
      if (
        !app ||
        app.viewId !== viewId ||
        (legacyRow !== undefined && legacyRow !== app.legacyRow) ||
        (revision !== undefined && revision !== app.revision)
      ) {
        return { ok: false, reason: 'not-an-app' }
      }
      const resolved = await resolveMcpAppCompletion(app)
      if (checkPreview && resolved.previewState === 'running') {
        return { ok: true, snapshot: { html: '', input: null, result: null, preview: true } }
      }
      const rowKey = [sessionId, itemId, viewId, app.legacyRow, app.revision]
      const pageKey =
        !checkPreview && htmlOffset !== undefined && app.revision
          ? JSON.stringify([...rowKey, resolved.documentPath])
          : undefined
      const html = pageKey && htmlOffset ? pagedHtml.get(pageKey) : undefined
      const snapshot =
        html !== undefined
          ? { html, input: null, result: null }
          : await readMcpAppSnapshot(resolved, !checkPreview, {
              sessionId,
              itemId,
              legacyRow: app.legacyRow
            })
      if (!snapshot) {
        return { ok: false, reason: 'gone' }
      }
      if (checkPreview) {
        const { input, result, cancelled, unavailable } = snapshot
        return { ok: true, snapshot: { html: '', input, result, cancelled, unavailable } }
      }
      if (pageKey && htmlOffset !== undefined && app.revision) {
        const page = mcpAppDocumentPage(snapshot, app.revision, htmlOffset)
        if (!page.ok || htmlOffset + page.snapshot.html.length === snapshot.html.length) {
          pagedHtml.delete(pageKey)
        } else if (html === undefined) {
          pagedHtml.set(pageKey, snapshot.html)
        }
        return page
      }
      if (app.revision && Buffer.byteLength(JSON.stringify(snapshot)) > 3 * 1024 * 1024) {
        return { ok: false, reason: 'gone' }
      }
      return { ok: true, snapshot, legacyRow: app.legacyRow }
    }
  }),
  // Calls spend the person's MCP credentials, so only their own clients make them.
  defineMethod({
    name: 'agentSession.mcpAppCallTool',
    permission: 'workspace',
    share: 'not-shared',
    params: AgentSessionMcpAppCallToolParams,
    handler: async (params, ctx): Promise<AgentSessionMcpAppCallToolResult> => {
      const { sessionId, itemId, viewId } = params
      const reply = await answer(async () => {
        // Receipts settle an existing effect even while new provider actions are paused.
        const viewKey = (legacyRow?: string) =>
          JSON.stringify([sessionId, itemId, viewId, legacyRow])
        if ('acknowledge' in params) {
          const app = (await appOfRow(ctx, sessionId, itemId, viewId)) ?? notAnApp()
          requireStructuredSessionHost(ctx, sessionId)
          if (params.legacyRow !== undefined && params.legacyRow !== app.legacyRow) {
            return notAnApp()
          }
          acknowledgeMcpAppCall(viewKey(app.legacyRow), params.acknowledge)
          return { result: { content: [] }, receipt: undefined }
        }
        using action = guardMcpAppAction(sessionId, itemId, viewId)
        const { app, agent, legacyRow } = await actionableApp(
          ctx,
          sessionId,
          itemId,
          viewId,
          params.legacyRow
        )
        action.check()
        requireStructuredSessionHost(ctx, sessionId)
        const { name, arguments: args, confirmed } = params
        const mobile = ctx.clientKind === 'mobile'
        if (confirmed && mobile) {
          throw new Error('This tool requires confirmation on a computer.')
        }
        return await runMcpAppCall(viewKey(legacyRow), mobile, name, () =>
          agent.callTool(
            sessionId,
            {
              server: app.server,
              tool: name,
              arguments: args,
              ...(confirmed ? { confirmed } : {})
            },
            () => {
              action.check()
              requireStructuredSessionHost(ctx, sessionId)
            }
          )
        )
      })
      if (!reply.ok) {
        return reply
      }
      const { result, receipt } = reply.value
      return { ok: true, value: result, ...(receipt && { receipt }) }
    }
  }),
  defineMethod({
    name: 'agentSession.mcpAppSetModelContext',
    permission: 'workspace',
    share: 'not-shared',
    params: AgentSessionMcpAppModelContextParams,
    handler: (
      {
        sessionId,
        itemId,
        viewId,
        legacyRow: displayedRow,
        content,
        structuredContent,
        inspect,
        removeIf
      },
      ctx
    ) =>
      answer(async () => {
        using action = guardMcpAppAction(sessionId, itemId, viewId)
        if (inspect || removeIf !== undefined) {
          const app = (await appOfRow(ctx, sessionId, itemId, viewId)) ?? notAnApp()
          action.check()
          requireStructuredSessionHost(ctx, sessionId)
          if (displayedRow !== app.legacyRow) {
            throw new Error('This app view has changed.')
          }
          return inspectMcpAppModelContext(sessionId, itemId, removeIf, app.viewId, app.legacyRow)
        }
        const text = [
          ...(content ?? []).map((block) => block.text),
          ...(structuredContent ? [JSON.stringify(structuredContent)] : [])
        ].join('\n')
        if (Buffer.byteLength(text, 'utf8') > MCP_APP_MODEL_CONTEXT_MAX_BYTES) {
          throw new Error('The context is too large for the agent.')
        }
        // Only agents that answer app requests carry the context into their turns.
        const { app, legacyRow } = await actionableApp(ctx, sessionId, itemId, viewId, displayedRow)
        action.check()
        requireStructuredSessionHost(ctx, sessionId)
        setMcpAppModelContext(sessionId, {
          itemId,
          viewId: app.viewId,
          legacyRow,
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
    handler: ({ sessionId, itemId, viewId, legacyRow, uri }, ctx) =>
      answer(async () => {
        using action = guardMcpAppAction(sessionId, itemId, viewId)
        const { app, agent } = await actionableApp(ctx, sessionId, itemId, viewId, legacyRow, true)
        action.check()
        return await agent.readResource(sessionId, { server: app.server, uri })
      }) satisfies Promise<AgentSessionMcpAppReadResourceResult>
  })
]
