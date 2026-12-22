// A bot chat's hung turn is stopped as its Stop button stops it; once it ends, the chat moves on.
import { structuredAgentSessionPayloadFingerprint } from '../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { mintAgentSessionOperationId } from '../runtime/orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import { BotChatStallWatch, type HungBotTurn } from './bot-chat-stall-watch'

type Host = Pick<StructuredAgentSessionHost, 'cancel' | 'usageLimitContinue' | 'deps'>

export function createBotHungTurns(deps: {
  host: () => Host | null
  isBotChat: (sessionId: string) => boolean
}) {
  const stopped = new Map<string, HungBotTurn>()
  const hasNextAgent = (sessionId: string) =>
    deps.host()?.usageLimitContinue.fallback.hasNextAgent(sessionId) === true
  const stop = async (sessionId: string, turn: HungBotTurn): Promise<void> => {
    const host = deps.host()
    // No agent to move to, or a person picked this turn's agent: the turn keeps running, as before.
    if (
      !host ||
      !(await host.usageLimitContinue.fallback.mayStopHungTurn(sessionId, turn.turnItemId)) ||
      // A tool or prompt that started while that was read makes it work again.
      !watch.stillHung(sessionId, turn)
    ) {
      return
    }
    stopped.set(sessionId, turn)
    const result = await host.cancel(
      { callerKey: 'bot-chat-stall' },
      {
        envelope: {
          sessionId,
          clientOperationId: mintAgentSessionOperationId(Date.now()),
          expectedRuntimeFence: host.deps.store.requireWritableRecord(sessionId).lease.runtimeFence,
          payloadFingerprint: structuredAgentSessionPayloadFingerprint({
            method: 'agentSession.cancel',
            sessionId,
            fields: { turnId: turn.turnId }
          })
        },
        turnId: turn.turnId
      }
    )
    if (!result.ok && stopped.get(sessionId) === turn) {
      stopped.delete(sessionId)
    }
  }
  const watch = new BotChatStallWatch({
    watches: (sessionId) => deps.isBotChat(sessionId) && hasNextAgent(sessionId),
    hung: (sessionId, turn) => {
      void stop(sessionId, turn).catch((error: unknown) => {
        stopped.delete(sessionId)
        console.warn('[bots] could not stop a hung chat turn', error)
      })
    }
  })
  return {
    statusChanged: (sessionId: string, status: 'working' | 'attention' | 'idle' | null) =>
      watch.observe(sessionId, status),
    /** The turn Orca stopped as hung ended: the chat moves to its next fallback agent. */
    turnEnded: (sessionId: string, turnId: string) => {
      const turn = stopped.get(sessionId)
      if (!turn || (turn.turnId !== turnId && turn.turnItemId !== turnId)) {
        return
      }
      stopped.delete(sessionId)
      void deps
        .host()
        ?.usageLimitContinue.fallback.moveUnresponsive(sessionId, { hungTurn: turn.turnItemId })
        .catch((error: unknown) => console.warn('[bots] could not move a hung chat', error))
    },
    dispose: () => watch.dispose()
  }
}
