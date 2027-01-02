// A bot chat's hung turn is stopped as its Stop button stops it; once it ends, the chat moves on.
import { structuredAgentSessionPayloadFingerprint } from '#shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { mintAgentSessionOperationId } from '../runtime/orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { ChatModelWaitJournal } from '../runtime/orchestration/workers/turn-stops/chat-model-wait-journal'
import { HUNG_TURN_STOP_CALLER as HUNG_STOP_CALLER } from '../native-chat/agent-session-journal/queued-messages/queued-message-pause-marks'
import { BotChatStallWatch, type HungBotTurn } from './bot-chat-stall-watch'

type Host = Pick<
  StructuredAgentSessionHost,
  'mutations' | 'usageLimitContinue' | 'deps' | 'conversation'
> & { reads: Pick<StructuredAgentSessionHost['reads'], 'sleepingUntil'> }

/** Failed Stops of one turn retried, each after another silent stretch. */
const HUNG_STOP_MAX_FAILURES = 3

export function createBotHungTurns(deps: {
  host: () => Host | null
  isBotChat: (sessionId: string) => boolean
  journal?: ChatModelWaitJournal
}) {
  /** `decided` ends the mark that the stopped turn's move is due. */
  type Stop = { turn: HungBotTurn; decided: () => void }
  const stopped = new Map<string, Stop>()
  /** Each chat's failed Stops of its latest silent turn, kept until that turn ends. */
  const failures = new Map<string, { turnItemId: string; count: number }>()
  const failedStops = (sessionId: string, turn: HungBotTurn): number => {
    const failed = failures.get(sessionId)
    return failed?.turnItemId === turn.turnItemId ? failed.count : 0
  }
  /** A failed Stop leaves the turn running: try again later, a few times at most. */
  const stopFailed = (sessionId: string, turn: HungBotTurn, attempt?: Stop): void => {
    attempt?.decided()
    if (attempt && stopped.get(sessionId) === attempt) {
      stopped.delete(sessionId)
    }
    const count = failedStops(sessionId, turn) + 1
    failures.set(sessionId, { turnItemId: turn.turnItemId, count })
    if (count < HUNG_STOP_MAX_FAILURES) {
      watch.rearm(sessionId, turn)
    }
  }
  const hasNextAgent = (sessionId: string) =>
    deps.host()?.usageLimitContinue.fallback.hasNextAgent(sessionId) === true
  const stop = async (sessionId: string, turn: HungBotTurn): Promise<void> => {
    const host = deps.host()
    // No agent to move to, or a person picked this turn's agent: the turn keeps running, as before.
    if (
      !host ||
      failedStops(sessionId, turn) >= HUNG_STOP_MAX_FAILURES ||
      !(await host.usageLimitContinue.fallback.mayStopHungTurn(sessionId, turn.turnItemId)) ||
      // A tool or prompt that started while that was read makes it work again.
      !watch.stillHung(sessionId, turn)
    ) {
      return
    }
    // Marked before an earlier Stop that left the turn running gives up its own mark.
    const attempt = {
      turn,
      decided: host.usageLimitContinue.fallback.expectMove(sessionId, turn.turnItemId)
    }
    stopped.get(sessionId)?.decided()
    stopped.set(sessionId, attempt)
    try {
      const result = await host.mutations.cancel(
        { callerKey: HUNG_STOP_CALLER },
        {
          envelope: {
            sessionId,
            clientOperationId: mintAgentSessionOperationId(Date.now()),
            expectedRuntimeFence:
              host.deps.store.requireWritableRecord(sessionId).lease.runtimeFence,
            payloadFingerprint: structuredAgentSessionPayloadFingerprint({
              method: 'agentSession.cancel',
              sessionId,
              fields: { turnId: turn.turnId }
            })
          },
          turnId: turn.turnId
        }
      )
      if (!result.ok) {
        stopFailed(sessionId, turn, attempt)
      }
    } catch (error) {
      stopFailed(sessionId, turn, attempt)
      console.warn('[bots] could not stop a hung chat turn', error)
    }
  }
  /** Moves the chat only when the Stop in force is the watchdog's: a person's Stop of the same
   *  turn, landing first, keeps the chat where it is. */
  const moveAfterOwnStop = async (sessionId: string, turn: HungBotTurn): Promise<void> => {
    const host = deps.host()
    const conversation = await host?.conversation(sessionId).catch(() => null)
    const stop = await conversation?.journal.queuedMessages.userStopInForce()
    if (host && stop?.event.caller === HUNG_STOP_CALLER) {
      await host.usageLimitContinue.fallback.moveUnresponsive(sessionId, {
        hungTurn: turn.turnItemId
      })
    }
  }
  const watch = new BotChatStallWatch(
    {
      watches: (sessionId) => deps.isBotChat(sessionId) && hasNextAgent(sessionId),
      sleepingUntil: (sessionId) => deps.host()?.reads.sleepingUntil(sessionId),
      hung: (sessionId, turn) => {
        void stop(sessionId, turn).catch((error: unknown) => {
          stopFailed(sessionId, turn)
          console.warn('[bots] could not stop a hung chat turn', error)
        })
      }
    },
    deps.journal
  )
  return {
    statusChanged: (sessionId: string, status: 'working' | 'attention' | 'idle' | null) =>
      watch.observe(sessionId, status),
    /** The turn Orca stopped as hung ended: the chat moves to its next fallback agent. */
    turnEnded: (sessionId: string, turnId: string) => {
      failures.delete(sessionId)
      const { turn, decided } = stopped.get(sessionId) ?? {}
      if (!turn || (turn.turnId !== turnId && turn.turnItemId !== turnId)) {
        return
      }
      stopped.delete(sessionId)
      void moveAfterOwnStop(sessionId, turn)
        .catch((error: unknown) => console.warn('[bots] could not move a hung chat', error))
        .finally(() => decided?.())
    },
    dispose: () => watch.dispose()
  }
}
