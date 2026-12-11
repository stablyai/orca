import { createHash, timingSafeEqual } from 'node:crypto'
import type { z } from 'zod'
import { botGroupTurnOperation, type BotGroupCorrect } from '../../shared/bots/bot-group'
import { sameBotGroupRoom } from '../../shared/bots/bot-group-display-placement'
import { ORCA_AGENT_SESSION_ID_ENV } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { sharedToolProcessCaller } from '../runtime/agent-session/environment/shared-tool-process-callers'
import type { BotGroupRuntime } from './bot-group-runtime'
import { groupOperationTurn, isGroupTurnStopped } from './bot-group-stopped-turn'

type CorrectionInput = z.infer<typeof BotGroupCorrect>

function denied(): never {
  throw new Error('Room corrections require a verified member serving the active owner message.')
}

function matchesProof(presented: string, issued: string | undefined): boolean {
  return Boolean(
    issued &&
    timingSafeEqual(
      createHash('sha256').update(presented).digest(),
      createHash('sha256').update(issued).digest()
    )
  )
}

export async function activeRoomOperation(host: StructuredAgentSessionHost, sessionId: string) {
  const item = (await host.currentWork(sessionId))?.activeTurn()?.item
  if (item?.body.kind !== 'turn' || item.body.state !== 'running') {
    return null
  }
  const { snapshot } = await (
    await host.journalReads(sessionId)
  ).operationWindow({
    itemIds: [item.itemId],
    throughAnchoredTurns: true,
    withoutToolOutput: true
  })
  const operationId = botGroupTurnOperation(snapshot, item.itemId)
  return operationId ? { operationId, itemId: item.itemId } : null
}

export async function bindCorrectionOwner(groups: BotGroupRuntime, input: CorrectionInput) {
  const host = getStructuredAgentSessionHost()
  const ownerSeat = () => {
    const seat = groups.store.memberOf(input.sessionId)
    const bot = groups.runtime.bots.list().find(({ id }) => id === seat?.member.botId)
    if (!seat || bot?.hostId !== 'local' || bot.paused || !groups.runtime.bots.enabled()) {
      return denied()
    }
    if (
      (input.groupId !== undefined && input.groupId !== seat.group.id) ||
      (input.threadId !== undefined && input.threadId !== seat.threadId)
    ) {
      return denied()
    }
    return { ...seat, bot }
  }
  if (!host) {
    return denied()
  }
  const requireProof = () => {
    const record = host.deps.store.getRecord(input.sessionId)
    const shared = sharedToolProcessCaller(input.sessionProof)
    if (
      !record ||
      (shared?.[ORCA_AGENT_SESSION_ID_ENV] !== input.sessionId &&
        !matchesProof(input.sessionProof, record.lease.ownerProcess?.spawnToken))
    ) {
      denied()
    }
  }
  requireProof()
  const seat = ownerSeat()
  const active = await activeRoomOperation(host, input.sessionId)
  if (!active) {
    return denied()
  }

  const verify = async () => {
    const currentTurn = (await host.currentWork(input.sessionId))?.activeTurn()?.item
    requireProof()
    const { group, threadId, member } = ownerSeat()
    const found = groupOperationTurn(groups, input.sessionId, active.operationId)
    if (
      !found ||
      currentTurn?.itemId !== active.itemId ||
      currentTurn.body.kind !== 'turn' ||
      currentTurn.body.state !== 'running' ||
      found.message.id !== input.ownerMessageId ||
      found.message.author.kind !== 'owner' ||
      !found.message.ownerInput ||
      !sameBotGroupRoom(found.message, { groupId: group.id, threadId }) ||
      found.message.automationRun ||
      found.message.reportOperationId ||
      found.message.requester ||
      found.message.rootRequestId ||
      found.message.fromItems ||
      found.message.fromReports ||
      found.turn.mailbox ||
      found.turn.botId !== member.botId ||
      isGroupTurnStopped(groups, found.message, found.turn)
    ) {
      return denied()
    }
    return { owner: found.message, room: group }
  }

  await verify()
  return { ...seat, host, operationId: active.operationId, verify }
}

export type BoundCorrectionOwner = Awaited<ReturnType<typeof bindCorrectionOwner>>
