import { mcpAppReceiptDevice } from '../../../../../native-chat/mcp-apps/mcp-app-receipt-device'
import { McpAppConfirmationRequired } from '../../../../../native-chat/mcp-apps/mcp-app-confirmation'
import type { RpcContext } from '../../../core'
import {
  requireInstalledStructuredHost,
  requireStructuredSessionHost
} from '../creation/structured-agent-session-gate'
import type { ChatCallRequest } from '../../../../../native-chat/mcp-apps/mcp-app-call-record'
import {
  McpAppToolOutcomeUnknown,
  recoverMcpAppCalls
} from '../../../../../native-chat/mcp-apps/mcp-app-tool-outcome'
import type {
  AgentSessionMcpAppCallToolResult,
  AgentSessionMcpAppRequestResult
} from '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-mcp-app-params'

export async function receiptAccess(ctx: RpcContext, sessionId: string, inspecting: boolean) {
  const mobile = ctx.clientKind === 'mobile'
  const restrictedDevice = mcpAppReceiptDevice(ctx)
  const installed = await requireInstalledStructuredHost(ctx, sessionId)
  return {
    mobile,
    restrictedDevice,
    check() {
      if (
        installed !== requireStructuredSessionHost(ctx, sessionId) ||
        installed.deps.store.deletedChats.hasSession(sessionId) ||
        (installed.deps.store.readOnly && !inspecting)
      ) {
        throw new Error('The chat is no longer available for app calls.')
      }
    }
  }
}

export async function reviewChatOutcomes(
  ctx: RpcContext,
  sessionId: string,
  request: ChatCallRequest
): Promise<AgentSessionMcpAppCallToolResult> {
  if (
    mcpAppReceiptDevice(ctx) !== undefined ||
    ctx.plugin ||
    ctx.caller?.kind === 'local-cli' ||
    (ctx.caller?.kind === 'paired-device' && ctx.caller.agent)
  ) {
    return { ok: false, message: 'Check these tool calls on the host computer.' }
  }
  const host = await requireInstalledStructuredHost(ctx, sessionId)
  const outcomes = await recoverMcpAppCalls(
    sessionId,
    request,
    () => {
      if (
        host !== requireStructuredSessionHost(ctx, sessionId) ||
        !host.deps.store.getRecord(sessionId) ||
        host.deps.store.deletedChats.hasSession(sessionId) ||
        ('acknowledgeChatOutcome' in request && host.deps.store.readOnly)
      ) {
        throw new Error('The chat is no longer available for review.')
      }
    },
    () => (host.deps.store.readOnly ? null : host.deps.store.listHeldSessionIds())
  )
  return { ok: true, value: { content: [] }, outcomes }
}

export async function answerMcpAppRequest<T>(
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
        ...(error.notDispatched && { notDispatched: true as const }),
        ...(error.previousTool && { previousTool: error.previousTool }),
        ...(error.attemptId && { attemptId: error.attemptId }),
        ...(error.receipt && { receipt: error.receipt })
      }
    }
    if (error instanceof McpAppConfirmationRequired) {
      return { ok: false, message: error.message, confirm: { tool: error.tool } }
    }
    return { ok: false, message: error instanceof Error ? error.message : String(error) }
  }
}
