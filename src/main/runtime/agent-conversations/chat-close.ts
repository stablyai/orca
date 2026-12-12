import {
  AGENT_CONVERSATION_REFUSAL_CODES as CODES,
  type ChatCloseResult
} from '../../../shared/agent-conversations/agent-conversation-contracts'
import { botHomeOfSession } from '../../../shared/bots/bot-home-of'
import { botOfHomeWorkspace } from '../../../shared/bots/bot-homes'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../shared/workspace-layout/layout-owner-switch'
import { assertBotGroupSessionAccess } from '../../bots/bot-group-session-access'
import { sideChatOwesRunHandover } from '../../bots/bot-side-chat-active-runs'
import { prepareClosingBotSideChatHandover } from '../../bots/bot-side-chat-handover'
import { callerTabPerson } from '../../bots/team-share/teammate-rules'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { StructuredAgentSessionCloseWork } from '../../native-chat/agent-session-wire/termination/structured-agent-session-close-work'
import {
  captureStructuredSessionSurface,
  retireCapturedStructuredSessionSurface,
  type StructuredSessionSurface
} from '../agent-session/lifecycle/structured-agent-session-close'
import { createChatOrcaSessionIdResolver } from '../orchestration/addressing/session-lineage/canonical-orca-session-id'
import {
  conversationRecordReader,
  resolveLineageRunningSession
} from '../orchestration/addressing/session-lineage/structured-session-lineage'
import { sessionTabPlaceCheck } from '../orchestration/mailbox/routing/structured-session-mail-address'
import { structuredSessionCloseSettled } from '../orchestration/terminal-authority/structured-sessions/structured-worker-authority'
import type { RpcContext } from '../rpc/core'
import { noteStructuredAgentSessionClose } from '../rpc/methods/structured-sessions/creation/structured-agent-session-close-before-create'
import { ensureStructuredHostOrRefusal } from '../rpc/methods/structured-sessions/creation/structured-agent-session-gate'
import { resolveAgentConversation } from './agent-conversation-address'
import { AgentConversationRefusal } from './agent-conversation-refusal'

/** `orca chat close`: stops the agent and retires the tab, keeping record and journal for Session
 *  History and `agent read`. A bot's side chat closes for good; its Home Chat never closes. */
export async function closeChat(
  ctx: RpcContext,
  params: { sessionId: string; force?: boolean }
): Promise<ChatCloseResult> {
  const resolved = await resolveAgentConversation(ctx.runtime, params.sessionId)
  const { orcaSessionId } = resolved
  if (resolved.kind === 'terminal') {
    throw new AgentConversationRefusal(
      CODES.chatIsTerminal,
      `Agent ${orcaSessionId} runs in a terminal, not a chat. Close its terminal with \`orca terminal close --terminal <handle>\`; \`orca agent show --id ${orcaSessionId}\` says where it is open.`
    )
  }
  // The session that continues the conversation now: a /clear root closes its current chat.
  const running = resolveLineageRunningSession(resolved.store, resolved.record.sessionId)
  if (running.kind !== 'here') {
    throw new AgentConversationRefusal(
      CODES.unavailable,
      running.kind === 'other-host'
        ? `Chat ${orcaSessionId} runs on another host. Close it there, or add \`--environment <host>\`.`
        : `Orca can't verify chat ${orcaSessionId}'s current conversation after /clear. Open it in Orca and try again.`
    )
  }
  const { sessionId } = running
  for (const id of new Set([orcaSessionId, sessionId])) {
    assertBotGroupSessionAccess(ctx.runtime, id)
  }
  const bot = botOfHomeWorkspace(ctx.runtime.bots.list(), running.record.location.workspaceId)
  if (
    bot &&
    botHomeOfSession(bot, orcaSessionId, createChatOrcaSessionIdResolver(resolved.store)) !== null
  ) {
    throw new AgentConversationRefusal(CODES.chatIsBotHome, `Cannot close ${bot.name}'s Home Chat.`)
  }
  const host = await ensureStructuredHostOrRefusal(ctx)
  const answer = (alreadyClosed: boolean): ChatCloseResult => ({
    closed: true,
    alreadyClosed,
    transcriptKept: true,
    sessionId,
    orcaSessionId
  })
  const surface = captureStructuredSessionSurface(host, sessionId, ctx.runtime)
  const handOver = prepareClosingBotSideChatHandover(host, sessionId, ctx.runtime)
  const owesRuns = () =>
    handOver !== null &&
    sideChatOwesRunHandover(ctx.runtime.getExistingOrchestrationDb(), sessionId)
  // A side chat's Runs leave with it; a close that couldn't move them says so, and closing again retries.
  const handOverRuns = async (): Promise<void> => {
    await handOver?.()
    if (owesRuns()) {
      throw new AgentConversationRefusal(
        CODES.unavailable,
        `Closed chat ${orcaSessionId}, but Orca couldn't hand its active Runs over to Home Chat. Run \`orca chat close --session ${orcaSessionId}\` again to retry.`
      )
    }
  }
  if (!isOpen(host, sessionId, surface)) {
    if (owesRuns()) {
      await handOverRuns()
    }
    return answer(true)
  }
  const starting = () =>
    host.reads.agentStarting(sessionId) || host.reads.startWindingDown(sessionId)
  const wasStarting = starting()
  // Judged in the session's lane, as the stop is: a turn can't start between the check and the stop.
  const admission: { refused?: StructuredAgentSessionCloseWork['state'] } = {}
  try {
    await host.close(
      sessionId,
      'user-close',
      params.force
        ? undefined
        : (work) => {
            if (work.state !== 'idle') {
              admission.refused = work.state
            }
            return work.state === 'idle'
          }
    )
  } catch (error) {
    throw admission.refused ? workingRefusal(orcaSessionId, admission.refused) : error
  }
  if (ORCA_LAYOUT_OWNER_IS_MAIN) {
    noteStructuredAgentSessionClose(sessionId, true)
  }
  const closed = await ctx.runtime.closeChatTabs({
    people: [callerTabPerson(ctx.callerScope)],
    sessionId
  })
  if (closed.hostList) {
    const retired = await retireCapturedStructuredSessionSurface(
      host,
      sessionId,
      surface,
      ctx.runtime
    )
    if (retired.error !== undefined) {
      throw retired.error
    }
  }
  if ((wasStarting || starting()) && !structuredSessionCloseSettled(sessionId)) {
    // The cut start's acquire may return long after: hand over once it has ended, without waiting on it.
    void host.reads
      .startAttemptsEnded(sessionId)
      .then(() => (structuredSessionCloseSettled(sessionId) ? handOver?.() : undefined))
      .catch((error: unknown) =>
        host.deps.logger.warn('handing over a closed chat after its cancelled start failed', {
          scope: 'cancelled-start-close',
          sessionId,
          error
        })
      )
  } else {
    await handOverRuns()
  }
  return answer(false)
}

/** Anything a close would end: a tab or a bot chat's background, a saved or shown tab, a live agent. */
function isOpen(
  host: StructuredAgentSessionHost,
  sessionId: string,
  surface: StructuredSessionSurface | null
): boolean {
  return (
    sessionTabPlaceCheck(conversationRecordReader(host.deps.store))(sessionId) !== 'closed' ||
    (surface?.tableId ?? null) !== null ||
    (surface?.presentation?.raw ?? null) !== null ||
    (surface?.presentation?.saved.length ?? 0) > 0 ||
    host.reads.agentRunning(sessionId) ||
    host.reads.startWindingDown(sessionId)
  )
}

function workingRefusal(
  orcaSessionId: string,
  state: StructuredAgentSessionCloseWork['state']
): AgentConversationRefusal {
  return new AgentConversationRefusal(
    CODES.chatWorking,
    state === 'busy'
      ? `Chat ${orcaSessionId} is currently working. Wait for its turn to finish, or pass --force to stop and close it.`
      : `Orca can't confirm chat ${orcaSessionId} is idle right now. Try again in a moment, or pass --force to stop and close it.`
  )
}
