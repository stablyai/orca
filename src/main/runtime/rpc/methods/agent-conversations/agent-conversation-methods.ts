import { defineMethod } from '../../core'
import {
  AgentListParams,
  AgentReadParams,
  AgentSendParams,
  AgentShowParams,
  AgentUnsendParams,
  AgentWaitParams
} from '../../../../../shared/rpc-contract/agent-conversation-params'
import type {
  AgentListResult,
  AgentReadResult,
  AgentSendResult,
  AgentShowResult,
  AgentUnsendResult,
  AgentWaitResult
} from '../../../../../shared/agent-conversations/agent-conversation-contracts'
import {
  agentConversationPlaces,
  projectAgentConversationList
} from '../../../agent-conversations/agent-conversation-list'
import { resolveAgentConversation } from '../../../agent-conversations/agent-conversation-address'
import { readAgentConversation } from '../../../agent-conversations/agent-conversation-read'
import { sendToAgentConversation } from '../../../agent-conversations/agent-conversation-send'
import { unsendToAgentConversation } from '../../../agent-conversations/agent-conversation-unsend'
import { waitForAgentSend } from '../../../agent-conversations/agent-conversation-wait'
import { agentsSeenBy } from '../../../../bots/team-share/bot-share-chats'
import { MEMBER_FILTERED } from '../../callers/rpc-method-callers'

// Listing reads every workspace's open agents, so no workspace page may hide one.
const AGENT_LIST_WORKTREE_LIMIT = 10_000

/** `orca agent list/show/read/send/unsend/wait`: agents by their Orca session ID. `send` writes
 *  one message into a chat, kept under its request ID; `unsend` only removes that caller's own
 *  still-waiting card; the rest never send to, start or wake an agent. */
export const AGENT_CONVERSATION_METHODS = [
  defineMethod({
    name: 'agent.list',
    permission: 'workspace',
    share: 'not-shared',
    // Agent ids, chat records and transcripts live on the host that runs the agent.
    callers: { phone: 'execution-host', teammate: MEMBER_FILTERED },
    params: AgentListParams,
    handler: async (params, context): Promise<AgentListResult> =>
      projectAgentConversationList(
        await context.runtime.parts.overview.getWorktreePs(
          AGENT_LIST_WORKTREE_LIMIT,
          true,
          false,
          params.worktreeId,
          {
            agentInventory: true,
            seesAgent: agentsSeenBy(context)
          }
        ),
        params
      )
  }),
  defineMethod({
    name: 'agent.show',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: AgentShowParams,
    handler: async (params, { runtime }): Promise<AgentShowResult> => {
      const resolved = await resolveAgentConversation(runtime.parts.host, params.id)
      return {
        orcaSessionId: resolved.orcaSessionId,
        kind: resolved.kind,
        places: await agentConversationPlaces(runtime, runtime.parts.sessions, resolved)
      }
    }
  }),
  defineMethod({
    name: 'agent.read',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: AgentReadParams,
    handler: async (params, ctx): Promise<AgentReadResult> =>
      readAgentConversation(
        ctx,
        await resolveAgentConversation(ctx.runtime.parts.host, params.id),
        params
      )
  }),
  defineMethod({
    name: 'agent.send',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: AgentSendParams,
    handler: async (params, ctx): Promise<AgentSendResult> => sendToAgentConversation(ctx, params)
  }),
  defineMethod({
    name: 'agent.unsend',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: AgentUnsendParams,
    handler: async (params, ctx): Promise<AgentUnsendResult> =>
      unsendToAgentConversation(ctx, params)
  }),
  defineMethod({
    name: 'agent.wait',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: AgentWaitParams,
    handler: async (params, ctx): Promise<AgentWaitResult> => waitForAgentSend(ctx, params)
  })
]
