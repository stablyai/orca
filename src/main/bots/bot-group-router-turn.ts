import { randomUUID } from 'node:crypto'
import { tidyUpSupported } from '../../shared/bot-types'
import type { BotGroup, BotGroupMessage } from '../../shared/bots/bot-group'
import { BotFailureError } from '../../shared/bots/bot-failure-copy'
import { agentSessionSendBodyFingerprint } from '../../shared/agent-session/requests/structured-agent-session-send-mutation'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { BotGroupRoutingPlan } from '../runtime/orchestration/db/bot-groups/bot-group-routing-db'
import { sendAgentTurn } from '../runtime/orchestration/turn-delivery/send-agent-turn'
import { startBotSession } from './bot-chat-session'
import { BOT_GROUP_ROUTER_SESSION_PREFIX } from './bot-look-around-policy'
import { requireStructuredHostUnlessShuttingDown } from './bot-structured-host'
import { withLimit } from './bot-background-run'
import { botMessageBody } from './bot-run-message-body'
import { watchBotTurnEnds, type BotTurnWatch } from './bot-run-turn-watch'
import type { BotGroupRuntime } from './bot-group-runtime'
import {
  buildBotGroupRouterRequest,
  parseBotGroupRouterDecision,
  routingRecipients
} from './bot-group-router-decision'

export const BOT_GROUP_ROUTER_TIMEOUT_MS = 15_000

export function assertBotGroupRouterActive(
  groups: BotGroupRuntime,
  message: BotGroupMessage,
  sessionId: string
): void {
  const row = groups.routing.get(message.id)
  const state = row?.receipt
  const active = row && groups.activeRouterTurns.get(row.operationId)
  if (
    !row ||
    state?.stage !== 'running' ||
    active?.sessionId !== sessionId ||
    active.controller.signal.aborted ||
    state.expires <= Date.now() ||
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
        member.session === plan.sessionId &&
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
  const sessionId = BOT_GROUP_ROUTER_SESSION_PREFIX + randomUUID()
  const stillActive = () => assertBotGroupRouterActive(groups, message, sessionId)
  const controller = new AbortController()
  const stopped = new Promise<undefined>((resolve) => {
    controller.signal.addEventListener('abort', () => resolve(undefined), { once: true })
  })
  let watch: BotTurnWatch | undefined
  let launch: Promise<string> | undefined
  let sessionHost: StructuredAgentSessionHost | undefined
  groups.activeRouterTurns.set(operationId, {
    sessionId,
    groupId: room.id,
    threadId: message.threadId,
    botId: plan.routerBotId,
    controller
  })
  try {
    const route = async () => {
      stillActive()
      const bot = groups.runtime.bots.list().find(({ id }) => id === plan.routerBotId)
      if (!bot || !tidyUpSupported(bot.agent)) {
        return undefined
      }
      const request = await buildBotGroupRouterRequest(groups, room, message, plan)
      const host = await requireStructuredHostUnlessShuttingDown(groups.runtime)
      stillActive()
      sessionHost = host
      launch = startBotSession(groups.runtime, bot, {
        sessionId,
        background: true,
        refuseDuringShutdown: true
      })
      await launch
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
    const response = await withLimit(
      Promise.race([route(), stopped]),
      Math.max(0, expires - Date.now())
    )
    return response === 'timed_out' ? undefined : response
  } catch {
    return undefined
  } finally {
    controller.abort()
    groups.activeRouterTurns.delete(operationId)
    watch?.dispose()
    if (launch && sessionHost) {
      const host = sessionHost
      void launch
        .catch(() => undefined)
        .then(() => host.close(sessionId, 'evict'))
        .catch((error: unknown) =>
          console.warn('[bot-groups] could not close router session', error)
        )
    }
  }
}
