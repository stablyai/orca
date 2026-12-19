// An MCP App's document and requests; its server comes from the journal row the host captured, never the client.

import { BoundedMap } from '../../../../../../shared/collections/bounded-map'
import {
  capturedApp,
  appOfRow,
  actionableApp,
  notAnApp
} from './structured-agent-session-mcp-app-row'
import {
  AgentSessionMcpAppCallToolParams,
  AgentSessionMcpAppDocumentParams,
  AgentSessionMcpAppModelContextParams,
  AgentSessionMcpAppReadResourceParams,
  type AgentSessionMcpAppCallToolResult,
  type AgentSessionMcpAppDocumentResult,
  type AgentSessionMcpAppModelContextResult,
  type AgentSessionMcpAppReadResourceResult
} from '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-mcp-app-params'
import { mcpAppDocumentPage } from '../../../../../../shared/native-chat/mcp-apps/mcp-app-document-pages'
import { guardMcpAppAction } from '../../../../../native-chat/mcp-apps/mcp-app-action-guard'
import { resolveMcpAppCompletion } from '../../../../../native-chat/mcp-apps/mcp-app-previews'
import {
  indexMcpAppHtml,
  readMcpAppHtmlRange
} from '../../../../../native-chat/mcp-apps/mcp-app-html-ranges'
import { readMcpAppSnapshot } from '../../../../../native-chat/mcp-apps/mcp-app-snapshot'
import { reserveMcpAppAdmission } from '../../../../../native-chat/mcp-apps/mcp-app-admission'
import {
  acknowledgeMcpAppCall,
  checkMcpAppCall,
  runMcpAppCall
} from '../../../../../native-chat/mcp-apps/mcp-app-tool-outcome'
import {
  answerMcpAppRequest,
  receiptAccess,
  reviewChatOutcomes
} from './structured-agent-session-mcp-app-answer'
import {
  inspectMcpAppModelContext,
  MCP_APP_MODEL_CONTEXT_MAX_BYTES,
  setMcpAppModelContext
} from '../../../../../native-chat/mcp-apps/mcp-app-model-context'
import { defineMethod } from '../../../core'
import { requireStructuredSessionHost } from '../creation/structured-agent-session-gate'

// Only HTML is needed beyond page one. Retain at most four bounded documents, never tool data.
const startedPages = new BoundedMap<string, true>({ maxEntries: 256 })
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
      using action = guardMcpAppAction(sessionId, itemId, viewId)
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
      action.check()
      if (checkPreview && resolved.previewState === 'running') {
        return { ok: true, snapshot: { html: '', input: null, result: null, preview: true } }
      }
      const rowKey = [sessionId, itemId, viewId, app.legacyRow, app.revision]
      const pageKey =
        !checkPreview && htmlOffset !== undefined && app.revision
          ? JSON.stringify([...rowKey, resolved.documentPath])
          : undefined
      const html = pageKey && htmlOffset ? pagedHtml.get(pageKey) : undefined
      if (pageKey && htmlOffset && app.revision && html === undefined) {
        if (!startedPages.get(pageKey)) {
          return { ok: false, reason: 'gone' }
        }
        const range = await readMcpAppHtmlRange(resolved.documentPath, app.revision, htmlOffset)
        action.check()
        return range
      }
      const snapshot =
        html !== undefined
          ? { html, input: null, result: null }
          : await readMcpAppSnapshot(resolved, !checkPreview, {
              sessionId,
              itemId,
              legacyRow: app.legacyRow,
              check: action.check
            })
      action.check()
      if (!snapshot) {
        return { ok: false, reason: 'gone' }
      }
      if (app.toolsDisabled) {
        snapshot.toolsDisabled = true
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
          startedPages.set(pageKey, true)
          indexMcpAppHtml(resolved.documentPath, snapshot.html)
          pagedHtml.set(pageKey, snapshot.html)
        }
        return page.ok && !htmlOffset ? { ...page, supportsAttemptId: true } : page
      }
      if (app.revision && Buffer.byteLength(JSON.stringify(snapshot)) > 3 * 1024 * 1024) {
        return { ok: false, reason: 'gone' }
      }
      return { ok: true, snapshot, legacyRow: app.legacyRow, supportsAttemptId: true }
    }
  }),
  // Calls spend the person's MCP credentials, so only their own clients make them.
  defineMethod({
    name: 'agentSession.mcpAppCallTool',
    permission: 'workspace',
    share: 'not-shared',
    params: AgentSessionMcpAppCallToolParams,
    handler: async (params, ctx): Promise<AgentSessionMcpAppCallToolResult> => {
      const { sessionId } = params
      if ('inspectChatOutcomes' in params || 'acknowledgeChatOutcome' in params) {
        return reviewChatOutcomes(ctx, sessionId, params)
      }
      const { itemId, viewId } = params
      const reply = await answerMcpAppRequest(async () => {
        const { mobile, restrictedDevice, check } = await receiptAccess(
          ctx,
          sessionId,
          'inspectOutcome' in params
        )
        const viewKey = (legacyRow?: string) => ({
          sessionId,
          restrictedDevice,
          view: JSON.stringify([sessionId, itemId, viewId, legacyRow])
        })
        if ('acknowledge' in params || 'inspectOutcome' in params) {
          const app = (await appOfRow(ctx, sessionId, itemId, viewId)) ?? notAnApp()
          check()
          if (params.legacyRow !== undefined && params.legacyRow !== app.legacyRow) {
            return notAnApp()
          }
          using _inspection = reserveMcpAppAdmission(viewKey().view, sessionId)
          await ('inspectOutcome' in params
            ? checkMcpAppCall(viewKey(app.legacyRow))
            : acknowledgeMcpAppCall(viewKey(app.legacyRow), params.acknowledge, check))
          check()
          return { result: { content: [] }, receipt: undefined }
        }
        using _admission = reserveMcpAppAdmission(viewKey().view, sessionId)
        using action = guardMcpAppAction(sessionId, itemId, viewId)
        const { app, agent, legacyRow, toolsDisabled } = await actionableApp(
          ctx,
          sessionId,
          itemId,
          viewId,
          params.legacyRow
        )
        action.check()
        check()
        if (toolsDisabled) {
          throw new Error('Tool calls require a new app view.')
        }
        const { name, arguments: args, confirmed } = params
        if (confirmed && mobile) {
          throw new Error('This tool requires confirmation on a computer.')
        }
        return await runMcpAppCall(
          viewKey(legacyRow),
          name,
          () =>
            agent.prepareToolCall(sessionId, {
              server: app.server,
              tool: name,
              arguments: args,
              ...(confirmed ? { confirmed } : {})
            }),
          () => {
            action.check()
            check()
          },
          mobile || params.acknowledgesDelivery === true,
          params.attemptId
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
      answerMcpAppRequest(async () => {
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
        const { app, legacyRow, capture } = await actionableApp(
          ctx,
          sessionId,
          itemId,
          viewId,
          displayedRow
        )
        action.check()
        requireStructuredSessionHost(ctx, sessionId)
        setMcpAppModelContext(sessionId, {
          itemId,
          viewId: app.viewId,
          legacyRow,
          capture,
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
      answerMcpAppRequest(async () => {
        using action = guardMcpAppAction(sessionId, itemId, viewId)
        const { app, agent } = await actionableApp(
          ctx,
          sessionId,
          itemId,
          viewId,
          legacyRow,
          'resource'
        )
        action.check()
        const reply = await agent.readResource(sessionId, { server: app.server, uri })
        action.check()
        return reply
      }) satisfies Promise<AgentSessionMcpAppReadResourceResult>
  })
]
