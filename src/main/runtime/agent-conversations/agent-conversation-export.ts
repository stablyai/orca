import type {
  ChatExportPage,
  ChatExportRequest
} from '../../../shared/agent-conversations/chat-export-contract'
import { botOfHome } from '../../bots/bot-home-membership'
import type { RpcContext } from '../rpc/core'
import {
  requireInstalledStructuredHost,
  requireStructuredAgentAudience
} from '../rpc/methods/structured-sessions/creation/structured-agent-session-gate'
import { resolveLineageRunningSession } from '../orchestration/addressing/session-lineage/structured-session-lineage'
import { resolveAgentConversation } from './agent-conversation-address'
import { AgentConversationRefusal } from './agent-conversation-refusal'
import { chatExportChanged, readChatExportPage } from './chat-export-page'
import { remoteRpcContentBudget } from '../../../shared/remote-runtime/rpc/remote-rpc-content-budget'
import { measureJsonWithinByteLimit } from '../rpc/methods/session-tabs/session-tabs-mobile-sender-budget'

export async function exportAgentConversationPage(
  ctx: RpcContext,
  request: ChatExportRequest
): Promise<ChatExportPage> {
  const resolved = await resolveAgentConversation(ctx.runtime, request.id)
  if (resolved.kind !== 'chat') {
    throw new AgentConversationRefusal('invalid_argument', 'Chat export requires an Orca chat ID.')
  }
  requireStructuredAgentAudience(ctx, resolved.record.provider)
  const running = resolveLineageRunningSession(resolved.store, resolved.record.sessionId)
  if (running.kind !== 'here') {
    throw new AgentConversationRefusal(
      'agent_unavailable',
      running.kind === 'other-host'
        ? 'This chat runs on another host. Add --environment <host> to export it.'
        : 'Orca cannot verify the current chat after /clear. Open the chat and try again.'
    )
  }
  const host = await requireInstalledStructuredHost(ctx, running.sessionId)
  const bot = botOfHome(ctx.runtime.bots, running.record.location)
  const metadata = {
    orcaSessionId: resolved.orcaSessionId,
    sessionId: running.sessionId,
    title: running.record.conversationName ?? null,
    agent: running.record.provider,
    bot: bot?.name ?? null,
    createdAt: running.record.createdAt
  }
  const metadataBytes = measureJsonWithinByteLimit(metadata, 64 * 1024)
  if (metadataBytes === null) {
    throw new AgentConversationRefusal(
      'chat_export_incomplete',
      'Chat export metadata is too large.'
    )
  }
  const page = await readChatExportPage(
    host,
    running.sessionId,
    request,
    remoteRpcContentBudget(ctx.requestId ?? '') - metadataBytes - 32
  )
  const after = resolveLineageRunningSession(resolved.store, resolved.record.sessionId)
  if (after.kind !== 'here' || after.sessionId !== running.sessionId) {
    chatExportChanged()
  }
  return { ...page, metadata }
}
