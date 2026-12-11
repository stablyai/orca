import { createHash } from 'node:crypto'
import type { Bot } from '../../shared/bot-types'
import {
  botGroupRemoteKey,
  type BotGroup,
  type BotGroupMember,
  type BotGroupMessage
} from '../../shared/bots/bot-group'
import { sameBotGroupRoom } from '../../shared/bots/bot-group-display-placement'
import type { BotGroupRemoteMember } from '../../shared/bots/bot-group-record-schema'
import { runKeyedSerializedOperation } from '../../shared/concurrency/keyed-serialized-operations'
import { mintAgentSessionOperationId } from '../runtime/orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import type { BoundCorrectionOwner } from './bot-group-correction-owner'
import { clarify, type CorrectionReference } from './bot-group-correction-request'
import {
  readLocalActivity,
  runningOnTopic,
  samePairedSeat
} from './bot-group-correction-topic-work'
import { validateBotGroupDisplayMove } from './bot-group-display-placement'
import { remoteAsksFor, remoteVisibleHistory } from './bot-group-remote-question'
import { routeBotGroupMessage } from './bot-group-routing'
import type { BotGroupRuntime } from './bot-group-runtime'
import { reserveGroupTurns } from './bot-group-turn-reservation'
import { readPairedBotRosters } from './paired-bot-rosters'

type TakeoverMember =
  | { kind: 'local'; bot: Bot; seat: BotGroupMember }
  | { kind: 'remote'; seat: BotGroupRemoteMember }

function takeoverMember(groups: BotGroupRuntime, room: BotGroup, requestedName: string) {
  const name = requestedName.trim().replace(/^@/, '').toLowerCase()
  const bots = groups.runtime.bots.list()
  const matches: TakeoverMember[] = room.members.flatMap((seat) => {
    const bot = bots.find(({ id, hostId }) => id === seat.botId && hostId === 'local')
    return bot?.name.toLowerCase() === name ? [{ kind: 'local', bot, seat }] : []
  })
  for (const seat of room.remoteMembers ?? []) {
    if (seat.name.toLowerCase() === name) {
      matches.push({ kind: 'remote', seat })
    }
  }
  if (matches.length > 1) {
    return clarify('Which member should take over? More than one member has that name.')
  }
  const member = matches[0]
  if (!member || (member.kind === 'local' && member.bot.paused)) {
    throw new Error('Choose an available member of this room to take over.')
  }
  return member
}

function sameTakeoverMember(before: TakeoverMember, current: TakeoverMember): boolean {
  return before.kind === 'remote'
    ? current.kind === 'remote' && samePairedSeat(before.seat, current.seat)
    : current.kind === 'local' &&
        before.seat.sessionId === current.seat.sessionId &&
        before.seat.botId === current.seat.botId
}

const unclearTopic = () => clarify('Which topic did you mean? Reply to it or give its message ID.')

export async function takeOverBotGroupTopic(
  groups: BotGroupRuntime,
  binding: BoundCorrectionOwner,
  requestedName: string,
  resolve: (owner: BotGroupMessage) => CorrectionReference | null
) {
  const { owner, room } = await binding.verify()
  const target = resolve(owner)
  if (!target) {
    return unclearTopic()
  }
  const member = takeoverMember(groups, room, requestedName)
  if (member.kind === 'clarify') {
    return member
  }
  if (member.kind === 'remote') {
    const { environmentId, botId } = member.seat
    const rosters = await readPairedBotRosters(groups.runtime, new Set([environmentId]))
    const roster = rosters.find((entry) => entry.environmentId === environmentId)
    if (
      !roster ||
      !('bots' in roster) ||
      !roster.bots.some((bot) => bot.id === botId && !bot.paused)
    ) {
      throw new Error('The remote member is unavailable to take over.')
    }
  }
  return runKeyedSerializedOperation(groups.queues, owner.groupId, async () => {
    const verified = await binding.verify()
    const currentTarget = resolve(verified.owner)
    if (
      currentTarget?.message.id !== target.message.id ||
      currentTarget.operationId !== target.operationId
    ) {
      return unclearTopic()
    }
    const currentMember = takeoverMember(groups, verified.room, requestedName)
    if (currentMember.kind === 'clarify') {
      return currentMember
    }
    if (!sameTakeoverMember(member, currentMember)) {
      throw new Error('The invited member is no longer available in this room.')
    }
    return reserveTakeover(
      groups,
      binding,
      verified.owner,
      verified.room,
      currentTarget,
      currentMember
    )
  })
}

async function reserveTakeover(
  groups: BotGroupRuntime,
  binding: BoundCorrectionOwner,
  owner: BotGroupMessage,
  room: BotGroup,
  target: CorrectionReference,
  member: TakeoverMember
) {
  const peer = member.kind === 'remote' ? member.seat : undefined
  const { id: memberId, name } =
    member.kind === 'local'
      ? member.bot
      : { id: botGroupRemoteKey(member.seat), name: member.seat.name }
  const activity = await readLocalActivity(room, binding)
  const { room: currentRoom } = await binding.verify()
  const roomHistory = groups.store.roomMessages(
    owner.groupId,
    owner.threadId,
    Number.MAX_SAFE_INTEGER
  )
  if (peer && !remoteVisibleHistory(roomHistory, peer).some(({ id }) => id === target.message.id)) {
    return clarify(
      'That paired member cannot see this message. Can you share the relevant context in the room?'
    )
  }
  const status = runningOnTopic(
    groups,
    currentRoom,
    target,
    roomHistory,
    activity,
    binding.operationId
  )
  const key = createHash('sha256')
    .update(JSON.stringify([owner.id, target.message.id, memberId]))
    .digest('hex')
  const id = `group-takeover-${key}`
  const existing = groups.store.message(id)
  if (
    existing &&
    (!existing.topicTakeover ||
      existing.rootRequestId !== owner.id ||
      !sameBotGroupRoom(owner, existing))
  ) {
    throw new Error('The takeover ID is already in use.')
  }
  if (
    existing ||
    status.running.some((turn) => turn.botId === memberId) ||
    status.remoteDeliveries.some((ask) => ask.botId === memberId)
  ) {
    if (existing) {
      routeBotGroupMessage(groups, id)
    }
    return { kind: 'takeover' as const, invitationId: existing?.id, ...status }
  }

  const { turns, contexts, history, completed } = await reserveGroupTurns(
    groups,
    currentRoom,
    owner.threadId,
    groups.runtime.bots.list(),
    [memberId],
    undefined,
    owner.sequence
  )
  const post = {
    id,
    groupId: owner.groupId,
    threadId: owner.threadId,
    author: { kind: 'owner' },
    topicTakeover: true,
    rootRequestId: owner.id,
    rootSequence: owner.sequence,
    displayPlacement: {
      kind: 'attach',
      messageId: target.message.id,
      ...(target.operationId ? { operationId: target.operationId } : {})
    },
    text: `${name}, your owner asked you to take over this topic (message ${target.message.id}).`,
    createdAt: Date.now(),
    turns
  } satisfies Omit<BotGroupMessage, 'sequence'>
  const { room: finalRoom } = await binding.verify()
  if (
    (member.kind === 'local' &&
      (!finalRoom.members.some(
        (seat) =>
          seat.sessionId === member.seat.sessionId &&
          (seat.stoppedThroughSequence ?? 0) < owner.sequence
      ) ||
        !groups.runtime.bots.list().some((bot) => bot.id === memberId && !bot.paused))) ||
    (peer && !finalRoom.remoteMembers?.some((seat) => samePairedSeat(seat, peer)))
  ) {
    throw new Error('The invited member is no longer available in this room.')
  }
  const asks = remoteAsksFor(finalRoom, [memberId], history, completed, post, finalRoom.name)
  validateBotGroupDisplayMove(
    groups.store,
    { ...post, sequence: owner.sequence },
    post.displayPlacement
  )
  groups.store.append(
    {
      ...post,
      remoteAsks: asks?.asks,
      routing: {
        operationId: mintAgentSessionOperationId(post.createdAt),
        receipt: asks?.bodies.size
          ? { stage: 'reserved', remoteBodies: [...asks.bodies] }
          : { stage: 'done' }
      }
    },
    contexts
  )
  groups.changed(owner.groupId)
  routeBotGroupMessage(groups, id)
  return { kind: 'takeover' as const, invitationId: id, ...status }
}
