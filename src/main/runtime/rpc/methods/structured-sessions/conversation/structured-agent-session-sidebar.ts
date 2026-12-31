import type { AgentSessionConversationView } from '#shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import {
  ArchiveChatParams,
  ListSidebarChatsParams,
  UnarchiveChatParams
} from '#shared/rpc-contract/structured-agent-session/structured-agent-session-sidebar-params'
import { defineMethod, type RpcContext } from '../../../core'
import { defineLayoutWriteMethod } from '../../../layout-write-method'
import {
  lineageLiveSession,
  readAgentSessionRecordStore
} from '../../../../orchestration/addressing/session-lineage/structured-session-lineage'
import { requireSidebarChatHost } from '../creation/structured-agent-session-gate'

async function resolveSidebarChatConversation(
  ctx: RpcContext,
  requestedSessionId: string
): Promise<AgentSessionConversationView> {
  const initialHost = await requireSidebarChatHost(ctx, requestedSessionId)
  const reader = readAgentSessionRecordStore()
  const sessionId =
    (reader && lineageLiveSession(reader, requestedSessionId)?.sessionId) ?? requestedSessionId
  const host =
    sessionId === requestedSessionId ? initialHost : await requireSidebarChatHost(ctx, sessionId)
  const conv = host.deps.store.getConversation(sessionId)
  if (
    !conv ||
    host.deps.store.deletedChats.hasSession(sessionId) ||
    conv.location.executionHostId !== host.deps.store.hostId
  ) {
    throw new Error('agent_session_identity_required')
  }
  return conv
}

export const STRUCTURED_AGENT_SESSION_SIDEBAR_METHODS = [
  defineMethod({
    name: 'agentSession.list',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: ListSidebarChatsParams,
    handler: async (params, ctx): Promise<RpcResultByMethod['agentSession.list']> => {
      await requireSidebarChatHost(ctx)
      return ctx.runtime.parts.threads.listSidebarChats(params)
    }
  }),
  defineLayoutWriteMethod({
    name: 'agentSession.archive',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: ArchiveChatParams,
    handler: async (params, ctx): Promise<RpcResultByMethod['agentSession.archive']> => {
      const conv = await resolveSidebarChatConversation(ctx, params.sessionId)
      return ctx.runtime.parts.threads.archiveSidebarChat(conv)
    }
  }),
  defineLayoutWriteMethod({
    name: 'agentSession.unarchive',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: UnarchiveChatParams,
    handler: async (params, ctx): Promise<RpcResultByMethod['agentSession.unarchive']> => {
      const conv = await resolveSidebarChatConversation(ctx, params.sessionId)
      return ctx.runtime.parts.threads.unarchiveSidebarChat(conv)
    }
  })
]
