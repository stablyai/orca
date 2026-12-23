import { defineMethod } from '../../core'
import { AgentBlindReviewParams } from '../../../../../shared/rpc-contract/agent-blind-review-params'
import {
  AgentListParams,
  AgentReadParams,
  AgentSendParams,
  AgentShowParams,
  AgentWaitParams
} from '../../../../../shared/rpc-contract/agent-conversation-params'
import type {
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

// Listing reads every workspace's open agents, so no workspace page may hide one.
const AGENT_LIST_WORKTREE_LIMIT = 10_000

/** Blind reviews bypass the session registry. Of the session operations below,
 * only `send` writes a message into a chat. */
export const AGENT_CONVERSATION_METHODS = [
  defineMethod({
    name: 'agent.blindReview',
    permission: 'workspace',
    share: 'not-shared',
    params: AgentBlindReviewParams,
    handler: async (params, { runtime, clientKind, plugin, windowKey, pairedDeviceId, signal }) => {
      if (clientKind !== undefined || plugin || windowKey || pairedDeviceId) {
        throw new Error('Blind review is only available to the local Orca CLI.')
      }
      const disabled = runtime.requireStore().getSettings().disabledTuiAgents
      if (
        disabled?.includes(params.agent) ||
        (params.agent === 'claude-agent-teams' && disabled?.includes('claude'))
      ) {
        throw new Error('The selected review agent is disabled.')
      }
      const { runNativeReview } =
        await import('../../../agent-session/blind-review/run-native-review')
      return runNativeReview(params, runtime.blindReviewDependencies(), signal)
    }
  }),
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
  })
]
