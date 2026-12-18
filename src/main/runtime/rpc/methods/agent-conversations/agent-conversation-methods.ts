import { defineMethod } from '../../core'
import {
  AgentConversationCommandParams,
  AgentListParams,
  AgentReadParams,
  AgentSendParams,
  AgentShowParams,
  AgentWaitParams
} from '../../../../../shared/rpc-contract/agent-conversation-params'
import type {
  AgentConversationCommandResult,
  AgentListResult,
  AgentReadResult,
  AgentSendResult,
  AgentShowResult,
  AgentWaitResult
} from '../../../../../shared/agent-conversations/agent-conversation-contracts'
import {
  agentConversationPlaces,
  projectAgentConversationList
} from '../../../agent-conversations/agent-conversation-list'
import { resolveAgentConversation } from '../../../agent-conversations/agent-conversation-address'
import { readAgentConversation } from '../../../agent-conversations/agent-conversation-read'
import { sendToAgentConversation } from '../../../agent-conversations/agent-conversation-send'
import { waitForAgentSend } from '../../../agent-conversations/agent-conversation-wait'
import { runAgentConversationCommand } from '../../../agent-conversations/agent-conversation-command'

// Listing reads every workspace's open agents, so no workspace page may hide one.
const AGENT_LIST_WORKTREE_LIMIT = 10_000

/** `orca agent list/show/read/send/wait/clear/compact`: agents by their Orca session ID. `send` writes
 *  one message into a chat, kept under its request ID; `clear` and `compact` run the chat's own
 *  command; the rest never send to, start or wake an agent. */
export const AGENT_CONVERSATION_METHODS = [
  defineMethod({
    name: 'agent.list',
    permission: 'workspace',
    share: 'not-shared',
    params: AgentListParams,
    handler: async (params, { runtime }): Promise<AgentListResult> =>
      projectAgentConversationList(
        await runtime.getWorktreePs(AGENT_LIST_WORKTREE_LIMIT, true, false, params.worktreeId, {
          includeSidebarHidden: true
        }),
        params
      )
  }),
  defineMethod({
    name: 'agent.show',
    permission: 'workspace',
    share: 'not-shared',
    params: AgentShowParams,
    handler: async (params, { runtime }): Promise<AgentShowResult> => {
      const resolved = await resolveAgentConversation(runtime, params.id)
      return {
        orcaSessionId: resolved.orcaSessionId,
        kind: resolved.kind,
        places: await agentConversationPlaces(runtime, resolved)
      }
    }
  }),
  defineMethod({
    name: 'agent.read',
    permission: 'workspace',
    share: 'not-shared',
    params: AgentReadParams,
    handler: async (params, ctx): Promise<AgentReadResult> =>
      readAgentConversation(ctx, await resolveAgentConversation(ctx.runtime, params.id), params)
  }),
  defineMethod({
    name: 'agent.send',
    permission: 'workspace',
    share: 'not-shared',
    params: AgentSendParams,
    handler: async (params, ctx): Promise<AgentSendResult> => sendToAgentConversation(ctx, params)
  }),
  defineMethod({
    name: 'agent.wait',
    permission: 'workspace',
    share: 'not-shared',
    params: AgentWaitParams,
    handler: async (params, ctx): Promise<AgentWaitResult> => waitForAgentSend(ctx, params)
  }),
  defineMethod({
    name: 'agent.clear',
    permission: 'workspace',
    share: 'not-shared',
    params: AgentConversationCommandParams,
    handler: async (params, ctx): Promise<AgentConversationCommandResult> =>
      runAgentConversationCommand(ctx, { id: params.id, command: 'clear' })
  }),
  defineMethod({
    name: 'agent.compact',
    permission: 'workspace',
    share: 'not-shared',
    params: AgentConversationCommandParams,
    handler: async (params, ctx): Promise<AgentConversationCommandResult> =>
      runAgentConversationCommand(ctx, { id: params.id, command: 'compact' })
  })
]
