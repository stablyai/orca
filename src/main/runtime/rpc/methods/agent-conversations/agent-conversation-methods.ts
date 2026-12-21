import { defineMethod } from '../../core'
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
import { requireInstalledStructuredHost } from '../structured-sessions/creation/structured-agent-session-gate'
import { resolveLineageRunningSession } from '../../../orchestration/addressing/session-lineage/structured-session-lineage'
import { AgentConversationRefusal } from '../../../agent-conversations/agent-conversation-refusal'
import { AGENT_CONVERSATION_REFUSAL_CODES as CODES } from '../../../../../shared/agent-conversations/agent-conversation-contracts'
import { sendToAgentConversation } from '../../../agent-conversations/agent-conversation-send'
import { waitForAgentSend } from '../../../agent-conversations/agent-conversation-wait'

// Listing reads every workspace's open agents, so no workspace page may hide one.
const AGENT_LIST_WORKTREE_LIMIT = 10_000

/** `orca agent list/show/read/send/wait`: agents by their Orca session ID. Only `send` writes: one
 *  message into a chat, kept under its request ID; the rest never send to, start or wake an agent. */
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
    name: 'agent.exportDialogue',
    permission: 'workspace',
    share: 'not-shared',
    params: AgentShowParams,
    handler: async ({ id }, ctx) => {
      if (
        ctx.caller?.kind !== 'local-cli' ||
        (ctx.callerScope && ctx.callerScope.kind !== 'owner')
      ) {
        throw new AgentConversationRefusal(
          CODES.unavailable,
          'Dialogue export requires the local owner CLI.'
        )
      }
      const resolved = await resolveAgentConversation(ctx.runtime, id)
      const unavailable = () =>
        new AgentConversationRefusal(
          CODES.unavailable,
          'Full dialogue export requires an exact, unchanged Pi conversation with a saved provider binding.'
        )
      if (resolved.kind !== 'chat' || resolved.record.provider !== 'pi') {
        throw unavailable()
      }
      const sessionId = resolved.record.sessionId
      const current = () => {
        const running = resolveLineageRunningSession(resolved.store, sessionId)
        return 'sessionId' in running && running.sessionId === sessionId
      }
      const providerChain = () => resolved.store.getRecord(sessionId)?.providerHandleChain
      const chain = providerChain()
      if (
        resolved.orcaSessionId !== sessionId ||
        !current() ||
        !!resolved.store.latestClearedFrom?.(sessionId) ||
        chain?.at(-1)?.handle.transport !== 'jsonl-rpc' ||
        chain.at(-1)?.handle.agent !== 'pi'
      ) {
        throw unavailable()
      }
      const identity = JSON.stringify(chain)
      const host = await requireInstalledStructuredHost(ctx, sessionId)
      const snapshot = await host.reads.visibleDialogueSnapshot(sessionId)
      if (!current() || JSON.stringify(providerChain()) !== identity) {
        throw unavailable()
      }
      return snapshot
    }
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
