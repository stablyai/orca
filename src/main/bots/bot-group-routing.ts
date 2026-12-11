import type {
  BotGroup,
  BotGroupDisplayPlacement,
  BotGroupMessage
} from '../../shared/bots/bot-group'
import { runKeyedSerializedOperation } from '../../shared/concurrency/keyed-serialized-operations'
import type {
  BotGroupRoutingPlan,
  BotGroupRoutingReceipt
} from '../runtime/orchestration/db/bot-groups/bot-group-routing-db'
import { validateBotGroupDisplayMove } from './bot-group-display-placement'
import { deliverTurn } from './bot-group-delivery'
import { deliverRemoteAsks } from './bot-group-remote'
import { remoteAsksFor } from './bot-group-remote-question'
import { routingRecipients } from './bot-group-router-decision'
import { BOT_GROUP_ROUTER_TIMEOUT_MS, runBotGroupRouterTurn } from './bot-group-router-turn'
import type { BotGroupRuntime } from './bot-group-runtime'
import { reserveGroupTurns } from './bot-group-turn-reservation'
import { uninvitedBotGroupReportRecipients } from './bot-group-report-recipients'

type BotGroupRouteResult = Awaited<ReturnType<typeof runBotGroupRouterTurn>>
type Unreserved = Extract<BotGroupRoutingReceipt, { stage: 'running' | 'pending' }>
type Decision = Extract<BotGroupRoutingReceipt, { stage: 'decided' }>

export function planBotGroupRoute(
  groups: BotGroupRuntime,
  room: BotGroup,
  input: {
    explicitPlacement: boolean
    addressed: boolean
    ids: string[]
  }
): { plan?: BotGroupRoutingPlan; audience: string[] } {
  const config = room.autoRouting
  const classifyTopic = config?.topicClassification === true && !input.explicitPlacement
  const selectRecipients = config?.recipientSelection === true && !input.addressed
  const audience = selectRecipients ? [] : input.ids
  if (!classifyTopic && !selectRecipients) {
    return { audience }
  }
  const router = routingRecipients(groups, room, Infinity).find(
    (member) => member.location === 'local' && member.id === config?.routerBotId
  )
  return router
    ? {
        audience,
        plan: {
          classifyTopic,
          selectRecipients,
          routerBotId: router.id,
          sessionId: router.session,
          revision: room.revision,
          fallback: routingRecipients(groups, room, Infinity, false)
            .filter((member) => audience.includes(member.id))
            .map(({ id, session }) => ({ id, session }))
        }
      }
    : { audience }
}

function displayDecision(
  groups: BotGroupRuntime,
  message: BotGroupMessage,
  plan: BotGroupRoutingPlan,
  result: NonNullable<BotGroupRouteResult>
): BotGroupDisplayPlacement | undefined {
  if (!plan.classifyTopic || message.displayPlacement) {
    return undefined
  }
  const { decision } = result
  const placement: BotGroupDisplayPlacement =
    decision.topic === 'new'
      ? { kind: 'root' }
      : {
          kind: 'attach',
          messageId: decision.targetMessageId,
          ...(decision.targetOperationId ? { operationId: decision.targetOperationId } : {})
        }
  validateBotGroupDisplayMove(groups.store, message, placement)
  return placement
}

function routedAudience(
  groups: BotGroupRuntime,
  room: BotGroup,
  message: BotGroupMessage,
  { plan }: Unreserved,
  result: BotGroupRouteResult
): Pick<Decision, 'audience' | 'placement'> {
  const available = routingRecipients(groups, room, message.sequence)
  const unchanged = (member: { id: string; session: string }) =>
    available.some(({ id, session }) => id === member.id && session === member.session)
  const fallback = fallbackAudience(groups, room, message, plan)
  if (
    !result ||
    plan.revision !== room.revision ||
    !unchanged({ id: plan.routerBotId, session: plan.sessionId })
  ) {
    return { audience: fallback }
  }
  const chosen = result.decision.recipientBotIds
  if (
    plan.selectRecipients &&
    !chosen.every((id) => result.roster.some((member) => member.id === id && unchanged(member)))
  ) {
    return { audience: fallback }
  }
  try {
    return {
      audience: plan.selectRecipients ? chosen : fallback,
      placement: displayDecision(groups, message, plan, result)
    }
  } catch {
    return { audience: fallback }
  }
}

function fallbackAudience(
  groups: BotGroupRuntime,
  room: BotGroup,
  message: BotGroupMessage,
  plan: BotGroupRoutingPlan
): string[] {
  const original = routingRecipients(groups, room, message.sequence, false)
  return plan.fallback
    .filter((member) =>
      original.some(({ id, session }) => id === member.id && session === member.session)
    )
    .map(({ id }) => id)
}

function reconcileDecision(
  groups: BotGroupRuntime,
  room: BotGroup,
  message: BotGroupMessage,
  { plan, audience, placement }: Decision
): Pick<Decision, 'audience' | 'placement'> {
  const fallback = fallbackAudience(groups, room, message, plan)
  const available = routingRecipients(groups, room, message.sequence)
  if (
    room.revision !== plan.revision ||
    !available.some(({ id, session }) => id === plan.routerBotId && session === plan.sessionId) ||
    (plan.selectRecipients && !audience.every((key) => available.some(({ id }) => id === key)))
  ) {
    return { audience: fallback }
  }
  try {
    const placed = message.displayPlacement ? undefined : placement
    if (placed) {
      validateBotGroupDisplayMove(groups.store, message, placed)
    }
    return { audience: plan.selectRecipients ? audience : fallback, placement: placed }
  } catch {
    return { audience: fallback }
  }
}

async function settleRoute(
  groups: BotGroupRuntime,
  message: BotGroupMessage,
  result: BotGroupRouteResult
): Promise<void> {
  await runKeyedSerializedOperation(groups.queues, message.groupId, async () => {
    const current = groups.store.message(message.id)
    const state = groups.routing.get(message.id)?.receipt
    if (
      !current ||
      !state ||
      (state.stage !== 'pending' && state.stage !== 'running' && state.stage !== 'decided')
    ) {
      return
    }
    const room = groups.store.room(current.groupId, current.threadId)
    const choice: Decision =
      state.stage === 'decided'
        ? state
        : {
            stage: 'decided',
            plan: state.plan,
            ...routedAudience(groups, room, current, state, result)
          }
    groups.routing.set(current.id, choice)
    const { audience, placement } = reconcileDecision(groups, room, current, choice)
    const { turns, contexts, history, completed } = await reserveGroupTurns(
      groups,
      room,
      current.threadId,
      groups.runtime.bots.list(),
      audience,
      undefined,
      current.sequence
    )
    const recipients = uninvitedBotGroupReportRecipients(groups, current, audience)
    const remote = remoteAsksFor(room, recipients, history, completed, current, room.name)
    groups.store.transaction(() => {
      const latest = groups.store.message(current.id) ?? current
      groups.routing.reserve(
        {
          ...latest,
          turns: turns.filter(({ botId }) => recipients.includes(botId)),
          ...(remote ? { remoteAsks: remote.asks } : {})
        },
        contexts
      )
      if (placement) {
        groups.store.setDisplayPlacement(latest, placement)
      }
      groups.routing.set(
        current.id,
        remote?.bodies.size
          ? { stage: 'reserved', remoteBodies: [...remote.bodies] }
          : { stage: 'done' }
      )
    })
    groups.changed(current.groupId)
  })
}

function startPendingRoute(groups: BotGroupRuntime, message: BotGroupMessage) {
  return runKeyedSerializedOperation(groups.queues, message.groupId, async () => {
    const row = groups.routing.get(message.id)
    if (row?.receipt.stage !== 'pending' || !groups.store.message(message.id)) {
      return undefined
    }
    const room = groups.store.room(message.groupId, message.threadId)
    const expires = Date.now() + BOT_GROUP_ROUTER_TIMEOUT_MS
    const { plan } = row.receipt
    groups.routing.set(message.id, { stage: 'running', plan, expires })
    return { room, plan, operationId: row.operationId, expires }
  })
}

/** The durable receipt owns reservation. The existing native and peer ledgers own delivery IDs. */
export function routeBotGroupMessage(groups: BotGroupRuntime, id: string): void {
  if (groups.activeRoutes.has(id) || !groups.runtime.bots.enabled()) {
    return
  }
  groups.activeRoutes.add(id)
  void (async () => {
    const message = groups.store.message(id)
    const row = groups.routing.get(id)
    if (!message || !row) {
      return
    }
    if (row.receipt.stage === 'pending' || row.receipt.stage === 'running') {
      const started = await startPendingRoute(groups, message)
      // A running receipt left by a restart takes the fallback without sending another router turn.
      const result = started
        ? await runBotGroupRouterTurn(
            groups,
            started.room,
            message,
            started.plan,
            started.operationId,
            started.expires
          )
        : undefined
      await settleRoute(groups, message, result)
    } else if (row.receipt.stage === 'decided') {
      await settleRoute(groups, message, undefined)
    }
    const ready = groups.store.message(id)
    if (!ready) {
      return
    }
    for (const turn of ready.turns) {
      void deliverTurn(groups, ready, turn)
    }
    const settled = groups.routing.get(id)?.receipt
    if (settled?.stage === 'reserved') {
      await deliverRemoteAsks(groups, ready, new Map(settled.remoteBodies), { routed: true })
      groups.routing.set(id, { stage: 'done' })
    }
  })()
    .catch((error: unknown) => console.warn('[bot-groups] routing could not settle', error))
    .finally(() => groups.activeRoutes.delete(id))
}

/** A remote question still waiting for classification can be stopped before it is reserved. */
export function stopPendingBotGroupRemoteRoutes(
  groups: BotGroupRuntime,
  groupId: string,
  threadId: string | undefined,
  botId: string | undefined
): BotGroupMessage[] {
  const reserved: BotGroupMessage[] = []
  for (const id of groups.routing.unsettled(groupId)) {
    const message = groups.store.message(id)
    const receipt = groups.routing.get(id)?.receipt
    if (!message || message.threadId !== threadId || !receipt || receipt.stage === 'done') {
      continue
    }
    if (receipt.stage === 'reserved') {
      reserved.push(message)
      continue
    }
    const { plan } = receipt
    const fallback = plan.fallback.filter(
      (member) => !member.id.startsWith('remote:') || (botId !== undefined && member.id !== botId)
    )
    if (fallback.length !== plan.fallback.length) {
      groups.routing.set(id, { ...receipt, plan: { ...plan, fallback } })
    }
  }
  return reserved
}
