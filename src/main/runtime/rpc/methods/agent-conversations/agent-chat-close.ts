import { defineLayoutWriteMethod } from '../../layout-write-method'
import { AgentCloseChatParams } from '../../../../../shared/rpc-contract/agent-conversation-params'
import { AGENT_CONVERSATION_REFUSAL_CODES } from '../../../../../shared/agent-conversations/agent-conversation-contracts'
import type {
  AgentChatCloseOutcome,
  AgentChatCloseResult
} from '../../../../../shared/agent-conversations/agent-chat-close-contracts'
import type { AgentStatusState } from '../../../../../shared/agent-status/contracts/agent-status-types'
import { chatPaneKey } from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import { agentHookServer } from '../../../../agent-hooks/server/agent-hook-server'
import { assertBotGroupSessionAccess } from '../../../../bots/bot-group-session-access'
import { resolveAgentConversation } from '../../../agent-conversations/agent-conversation-address'
import { AgentConversationRefusal } from '../../../agent-conversations/agent-conversation-refusal'
import { chatCloseVerdict } from '../../../agent-conversations/agent-chat-close-verdict'
import { runsForBot } from '../../../../bots/bot-session-tabs'
import { canonicalOrcaSessionId } from '../../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import { sessionCallerOf } from '../../../orchestration/addressing/orchestration-caller-identity'
import { resolveLineageRunningSession } from '../../../orchestration/addressing/session-lineage/structured-session-lineage'
import type { StructuredAgentSessionCloseWork } from '../../../../native-chat/agent-session-wire/termination/structured-agent-session-close-work'
import type { StructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { RpcContext } from '../../core'
import { closeStructuredChat } from '../structured-sessions/conversation/structured-agent-session-close-method'
import { requireCloseChatHost } from '../structured-sessions/creation/structured-agent-session-gate'

/** `orca chat close`: the same close as the tab X, decided on the host so every client gets the
 *  same answer. With `dryRun` it runs the same checks and closes nothing. */
export const AGENT_CHAT_CLOSE_METHODS = [
  defineLayoutWriteMethod({
    name: 'agent.closeChat',
    permission: 'workspace',
    share: 'not-shared',
    params: AgentCloseChatParams,
    handler: async (params, ctx): Promise<AgentChatCloseResult> => {
      const host = await requireCloseChatHost(ctx)
      // A chat open right after startup has no tab row until restoration lands.
      await ctx.runtime.restoreStructuredAgentSessionTabs()
      const results: AgentChatCloseOutcome[] = []
      for (const id of params.ids) {
        results.push(
          await closeOne(ctx, host, id, params.force === true, params.dryRun === true).catch(
            (error: unknown): AgentChatCloseOutcome => ({
              id,
              status: 'refused',
              reason: 'close_failed',
              message: error instanceof Error ? error.message : String(error)
            })
          )
        )
      }
      return { results }
    }
  })
]

async function closeOne(
  ctx: RpcContext,
  host: StructuredAgentSessionHost,
  id: string,
  force: boolean,
  dryRun: boolean
): Promise<AgentChatCloseOutcome> {
  let resolved: Awaited<ReturnType<typeof resolveAgentConversation>>
  try {
    resolved = await resolveAgentConversation(ctx.runtime, id)
  } catch (error) {
    if (!(error instanceof AgentConversationRefusal)) {
      throw error
    }
    return error.code === AGENT_CONVERSATION_REFUSAL_CODES.unknown
      ? { id, status: 'not_found', message: error.message }
      : { id, status: 'refused', reason: error.code, message: error.message }
  }
  const { orcaSessionId } = resolved
  if (resolved.kind !== 'chat') {
    return {
      id,
      orcaSessionId,
      status: 'refused',
      reason: 'not_a_chat',
      message: 'Terminal agents are not chats.'
    }
  }
  // The conversation runs in the session its /clear lineage ends at.
  const running = resolveLineageRunningSession(resolved.store, resolved.record.sessionId)
  if (running.kind !== 'here') {
    return {
      id,
      orcaSessionId,
      status: 'refused',
      reason: running.kind === 'other-host' ? 'other_host' : 'unverifiable',
      message:
        running.kind === 'other-host'
          ? 'This chat runs on another host; close it there.'
          : running.reason
    }
  }
  const sessionId = running.sessionId
  assertBotGroupSessionAccess(ctx.runtime, sessionId)
  // A hidden tab with a provider still up is a half-failed close: retry the shutdown. A bot's
  // chat runs on without a tab on purpose.
  const open =
    host.getSessionTabId(sessionId) !== null ||
    (!runsForBot(ctx.runtime.bots, sessionId) && host.reads.agentRunning(sessionId))
  const caller = sessionCallerOf(ctx.orchestrationCaller)
  const verdict = chatCloseVerdict({
    kind: 'chat',
    open,
    states: chatStates(sessionId),
    isCaller:
      caller !== undefined &&
      (caller.sessionId === sessionId ||
        caller.orcaSessionId === sessionId ||
        canonicalOrcaSessionId(caller.orcaSessionId, resolved.store) === orcaSessionId),
    force
  })
  if (verdict.status !== 'close') {
    return { id, orcaSessionId, ...verdict }
  }
  if (dryRun) {
    // Read-only: the host's own work (an accepted send not yet journaled) counts as in a real close.
    if (!force && !runsForBot(ctx.runtime.bots, sessionId) && host.closeProbe(sessionId).ownsWork) {
      return { id, orcaSessionId, status: 'skipped', reason: 'working' }
    }
    return { id, orcaSessionId, status: 'would_close' }
  }
  // The host re-judges idleness in the session's lane, so a turn accepted after the snapshot is kept.
  let seen: StructuredAgentSessionCloseWork['state'] | undefined
  let superseded = false
  try {
    ;({ superseded } = await closeStructuredChat(
      ctx,
      sessionId,
      () => host,
      force
        ? undefined
        : (work) => {
            seen = work.state
            return work.state === 'idle'
          },
      force
    ))
  } catch (error) {
    if (seen === 'busy') {
      return { id, orcaSessionId, status: 'skipped', reason: 'working' }
    }
    if (seen === 'unknown') {
      return {
        id,
        orcaSessionId,
        status: 'refused',
        reason: 'unverifiable',
        message: 'Orca could not tell whether this chat is idle.'
      }
    }
    throw error
  }
  if (superseded) {
    return { id, orcaSessionId, status: 'skipped', reason: 'tab_replaced' }
  }
  return { id, orcaSessionId, status: 'closed' }
}

function chatStates(sessionId: string): AgentStatusState[] {
  return agentHookServer
    .getPublicStatusSnapshotForPane(chatPaneKey(sessionId))
    .filter((status) => status.structuredHost !== undefined)
    .map((status) => status.state)
}
