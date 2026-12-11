import type { BotGroup, BotGroupMessage } from '../../shared/bots/bot-group'
import { BotFailureError } from '../../shared/bots/bot-failure-copy'
import { agentSessionSendBodyFingerprint } from '../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { structuredAgentSessionPayloadFingerprint } from '../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { structuredAgentSessionSendTurn } from '../../shared/structured-agent-session-send-turn'
import { observeStructuredSend } from '../native-chat/agent-session-wire/delivery/structured-agent-session-send-observation'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { BotGroupRoutingPlan } from '../runtime/orchestration/db/bot-groups/bot-group-routing-db'
import { mintAgentSessionOperationId } from '../runtime/orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import { sendAgentTurn } from '../runtime/orchestration/turn-delivery/send-agent-turn'
import { requireStructuredHostUnlessShuttingDown } from './bot-structured-host'
import { withLimit } from './bot-background-run'
import { botMessageBody } from './bot-run-message-body'
import { watchBotTurnEnds, type BotRunSend, type BotTurnWatch } from './bot-run-turn-watch'
import type { BotGroupRuntime } from './bot-group-runtime'
import {
  buildBotGroupRouterRequest,
  parseBotGroupRouterDecision,
  routingRecipients
} from './bot-group-router-decision'

export const BOT_GROUP_ROUTER_TIMEOUT_MS = 15_000

async function cancelTimedOutTurn(
  host: StructuredAgentSessionHost,
  send: BotRunSend
): Promise<void> {
  const { sessionId } = send
  const observed = await observeStructuredSend(host, send)
  const placed = structuredAgentSessionSendTurn(observed.journal, send)
  if (placed.kind !== 'turn' || placed.turn.state !== 'running') {
    return
  }
  const { turnId } = placed.turn
  await host.cancel(
    { callerKey: 'bot-group-router-timeout' },
    {
      turnId,
      envelope: {
        sessionId,
        clientOperationId: mintAgentSessionOperationId(Date.now()),
        expectedRuntimeFence: host.deps.store.requireWritableRecord(sessionId).lease.runtimeFence,
        payloadFingerprint: structuredAgentSessionPayloadFingerprint({
          method: 'agentSession.cancel',
          sessionId,
          fields: { turnId }
        })
      }
    }
  )
}

export function assertBotGroupRouterActive(
  groups: BotGroupRuntime,
  message: BotGroupMessage,
  sessionId: string
): void {
  const row = groups.routing.get(message.id)
  const state = row?.receipt
  if (
    !row ||
    state?.stage !== 'running' ||
    !groups.activeRouterTurns.has(row.operationId) ||
    state.expires <= Date.now() ||
    state.plan.sessionId !== sessionId ||
    !groups.runtime.bots.enabled()
  ) {
    throw new BotFailureError('groupTurnInactive')
  }
  const room = groups.store.room(message.groupId, message.threadId)
  const { plan } = state
  if (
    room.revision !== plan.revision ||
    !routingRecipients(groups, room, message.sequence).some(
      (member) =>
        member.id === plan.routerBotId &&
        member.session === sessionId &&
        member.location === 'local'
    )
  ) {
    throw new BotFailureError('groupTurnInactive')
  }
}

export async function runBotGroupRouterTurn(
  groups: BotGroupRuntime,
  room: BotGroup,
  message: BotGroupMessage,
  plan: BotGroupRoutingPlan,
  operationId: string,
  expires: number
) {
  const { sessionId } = plan
  const stillActive = () => assertBotGroupRouterActive(groups, message, sessionId)
  let watch: BotTurnWatch | undefined
  let cancel: (() => Promise<void>) | undefined
  groups.activeRouterTurns.add(operationId)
  try {
    const route = async () => {
      stillActive()
      const request = await buildBotGroupRouterRequest(groups, room, message, plan)
      const host = await requireStructuredHostUnlessShuttingDown(groups.runtime)
      stillActive()
      const body = {
        ...botMessageBody(request.prompt),
        from: { kind: 'agent' as const, senders: [], orchestration: null }
      }
      const originalSend = {
        sessionId,
        clientMessageId: operationId,
        fingerprint: agentSessionSendBodyFingerprint(sessionId, body)
      }
      cancel = () => cancelTimedOutTurn(host, originalSend)
      watch = watchBotTurnEnds(host)
      const outcome = await sendAgentTurn({
        kind: 'structured-session',
        host,
        sessionId,
        callerKey: `bot-group-router:${room.id}`,
        admissionOnly: true,
        turn: {
          body,
          operationId,
          expectedRuntimeFence: host.deps.store.requireWritableRecord(sessionId).lease.runtimeFence,
          delivery: 'queue',
          beforeRun: stillActive,
          admitting: stillActive
        }
      })
      if (outcome.kind === 'refused' || Date.now() >= expires) {
        return undefined
      }
      const ended = await watch.next({
        ...originalSend,
        clientMessageId: outcome.clientMessageId
      })
      if ('outcome' in ended && ended.outcome === 'success' && Date.now() < expires) {
        const decision = parseBotGroupRouterDecision(ended.message, plan, request)
        return decision ? { decision, roster: request.roster } : undefined
      }
      return undefined
    }
    const response = await withLimit(route(), Math.max(0, expires - Date.now()))
    if (response === 'timed_out') {
      void cancel?.().catch(() => undefined)
      return undefined
    }
    return response
  } catch {
    return undefined
  } finally {
    groups.activeRouterTurns.delete(operationId)
    watch?.dispose()
  }
}
