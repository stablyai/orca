import type { AgentJournalTurnOutcome } from '#shared/agent-status/lifecycle/agent-turn-outcome'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalSubmission } from '#shared/agent-session/journal/agent-session-journal-types'
import { getBotModelRelayController } from './bot-model-relay-registry'
import type { BotRunSend, BotTurnEnd } from './bot-run-turn-watch'

export type BotRunRelaySend = {
  sessionId: string
  clientMessageId: string
  fingerprint: string
}

export type BotRunRelayFollow = { redirect: BotRunRelaySend } | 'waiting' | null

async function followBotRunRelay(
  sessionId: string,
  failedTurnIds: readonly string[]
): Promise<BotRunRelayFollow> {
  const relay = getBotModelRelayController()
  if (!relay) {
    return null
  }
  // Its turn's end can be read before the relay has claimed it.
  await relay.turnTakenOver(sessionId, failedTurnIds.filter(Boolean))
  let waiting = false
  for (const failedTurnId of failedTurnIds) {
    if (!failedTurnId) {
      continue
    }
    const next = relay.nextSendForTurn(sessionId, failedTurnId)
    if (next) {
      return {
        redirect: {
          sessionId: next.sessionId,
          clientMessageId: next.clientMessageId,
          fingerprint: next.fingerprint
        }
      }
    }
    waiting ||= relay.isTurnDeferred(sessionId, failedTurnId)
  }
  return waiting ? 'waiting' : null
}

export function followRefusedBotRun(send: {
  sessionId: string
  clientMessageId: string
}): Promise<BotRunRelayFollow> {
  return followBotRunRelay(send.sessionId, [agentJournalSubmissionKey(send.clientMessageId)])
}

export async function refusedBotRunEnd(
  send: BotRunSend,
  rejection: AgentJournalSubmission['rejection'] | undefined
): Promise<BotTurnEnd | { redirect: BotRunSend } | null> {
  const relay = await followRefusedBotRun(send)
  return relay === 'waiting'
    ? null
    : (relay ?? {
        outcome: 'failure',
        message: '',
        refused: true,
        ...(rejection ? { refusal: rejection } : {})
      })
}

export function followFailedBotRun(
  sessionId: string,
  turnIds: readonly string[]
): Promise<BotRunRelayFollow> {
  return followBotRunRelay(sessionId, turnIds)
}

export async function followUnsettledBotRun(
  cut: boolean,
  outcome: AgentJournalTurnOutcome | null,
  sent: { itemId: string; turn: { turnId: string; state: string } },
  sessionId: string
): Promise<{ result: BotTurnEnd | { redirect: BotRunSend } | null } | null> {
  if (cut || (outcome !== 'failure' && (outcome || sent.turn.state !== 'interrupted'))) {
    return null
  }
  const relay = await followBotRunRelay(sessionId, [sent.itemId, sent.turn.turnId])
  return relay ? { result: relay === 'waiting' ? null : relay } : null
}
