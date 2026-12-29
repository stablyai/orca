import type { BotController } from '../core/bot-controller'
import { BotFailureError } from '../../../shared/bots/core/bot-failure-copy'
import { randomUUID } from 'node:crypto'
import { InvalidArgumentError } from '../../runtime/rpc/rpc-argument-errors'
import { botAvatarUploadLabel } from '../avatars/bot-avatar-revision'
import { isCompleteBotAvatarPng } from '../avatars/bot-avatar-png'
import { removeBotGroupAvatar, writeBotGroupAvatar } from './bot-group-avatar'
import type { z } from 'zod'
import {
  botGroupRoomMembers,
  type BotGroup,
  type BotGroupCreate,
  type BotGroupMember,
  type BotGroupUpdate
} from '../../../shared/bots/groups/bot-group'
import { frozenBotGroupTurnItems } from './bot-group-frozen-turn-items'
import { botChatReads } from '../chats/bot-chat-reads'
import type { BotGroupTurnStretch } from '../../../shared/bots/groups/bot-group-turn-takeovers'
import { groupTakesOver } from './bot-group-follow-up-delivery'
import type { Bot } from '../../../shared/bot-types'
import { runKeyedSerializedOperation } from '../../../shared/concurrency/keyed-serialized-operations'
import {
  newBotGroupSeatPermissions,
  type NewBotGroupSeatPermissions
} from '../workspaces/bot-home-permission-sync'
import type { BotGroupRuntime } from './bot-group-runtime'
import * as remote from './bot-group-remote'
import { closeSessions, startMembers } from './bot-group-member-sessions'
import { publishMembershipRevocation } from './bot-group-membership-revocation'
import { removeBotGroupHome } from '../workspaces/bot-home-workspace'

/** The bots behind these ids, refusing duplicates and bots this host cannot run in a room. */
export function requireGroupBots(groups: BotGroupRuntime, ids: readonly string[]): Bot[] {
  groups.runtime.parts.bots.records.assertEnabled()
  if (new Set(ids).size !== ids.length) {
    throw new BotFailureError('groupBotTwice')
  }
  return ids.map((id) => {
    const bot = groups.runtime.parts.bots.records.list().find((bot) => bot.id === id)
    if (!bot) {
      throw new BotFailureError('groupBotGone')
    }
    if (bot.hostId !== 'local') {
      throw new BotFailureError('groupLocalOnly')
    }
    return bot
  })
}

export async function createBotGroup(
  groups: BotGroupRuntime,
  input: z.infer<typeof BotGroupCreate>
): Promise<BotGroup> {
  const bots = requireGroupBots(groups, input.botIds)
  const remoteMembers = await remote.resolveNewGroupRemoteMembers(groups, bots, input)
  const id = randomUUID()
  const permissions = newBotGroupSeatPermissions(groups.runtime)
  const members = await startMembers(groups, bots, permissions)
  let home: Awaited<ReturnType<BotController['createGroupHome']>> | null = null
  try {
    home = await groups.runtime.parts.bots.records.createGroupHome(input.name, bots[0].agent)
    const group: BotGroup = {
      id,
      name: input.name,
      hostId: 'local',
      revision: 1,
      ...home,
      members,
      ...(remoteMembers.length > 0 ? { remoteMembers } : {}),
      replyMode: { kind: 'bot', botId: bots[0].id },
      createdAt: Date.now()
    }
    groups.store.put(group)
    permissions.save()
    groups.trackHomeFolderId?.(group.folderWorkspaceId)
    groups.changed()
    return group
  } catch (error) {
    await closeSessions(groups, members)
    if (home) {
      await removeBotGroupHome(groups.runtime, home).catch(() => undefined)
    }
    throw error
  }
}

export async function updateBotGroup(
  groups: BotGroupRuntime,
  input: z.infer<typeof BotGroupUpdate>
): Promise<BotGroup> {
  const computers = await remote.checkRemoteComputers(groups, input)
  return runKeyedSerializedOperation(groups.queues, input.groupId, async () => {
    const previous = groups.store.get(input.groupId)
    if (previous.revision !== input.revision) {
      throw new BotFailureError('groupChanged')
    }
    const png =
      typeof input.avatarPng === 'string' ? Buffer.from(input.avatarPng, 'base64') : input.avatarPng
    if (png && !(await isCompleteBotAvatarPng(png))) {
      throw new Error('bot_avatar_invalid')
    }
    const avatar = png ? botAvatarUploadLabel(png) : png
    const botIds = input.botIds ?? previous.members.map(({ botId }) => botId)
    const bots = requireGroupBots(groups, botIds)
    const remoteMembers = remote.resolveRemoteMembers(groups, bots, input, previous, computers)
    const joiningBots = bots.filter(
      (bot) => !previous.members.some((member) => member.botId === bot.id)
    )
    // A bot that joins gets a session in every room, as each room's members do.
    const joining: BotGroupMember[][] = []
    const permissions = newBotGroupSeatPermissions(groups.runtime)
    try {
      if (joiningBots.length > 0) {
        for (const _room of botGroupRoomMembers(previous)) {
          joining.push(await startMembers(groups, joiningBots, permissions))
        }
      }
      const roster = (room: readonly BotGroupMember[], fresh: readonly BotGroupMember[]) =>
        bots.flatMap(
          (bot) =>
            room.find((member) => member.botId === bot.id) ??
            fresh.find((member) => member.botId === bot.id) ??
            []
        )
      const replyMode = input.replyMode ?? previous.replyMode
      if (
        replyMode.kind === 'bot' &&
        input.replyMode &&
        !bots.some((bot) => bot.id === replyMode.botId)
      ) {
        // A remote member answers when mentioned or in "all"; the default stays on this computer.
        throw new BotFailureError('groupReplierGone')
      }
      const next: BotGroup = {
        ...previous,
        name: input.name ?? previous.name,
        ...(avatar !== undefined && { avatar }),
        members: roster(previous.members, joining[0] ?? []),
        remoteMembers: remoteMembers.length > 0 ? remoteMembers : undefined,
        ...(previous.threads && {
          threads: previous.threads.map((thread, index) => ({
            ...thread,
            members: roster(thread.members, joining[index + 1] ?? [])
          }))
        }),
        replyMode
      }
      return await retireMembers(groups, next, permissions, png)
    } catch (error) {
      await closeSessions(groups, joining.flat())
      throw error
    }
  })
}

/** A deleted bot leaves every room as a membership removal would. */
export async function removeBotFromGroups(groups: BotGroupRuntime, botId: string): Promise<void> {
  const staying = (member: BotGroupMember) => member.botId !== botId
  for (const { id } of groups.store.list({ strict: true })) {
    await runKeyedSerializedOperation(groups.queues, id, async () => {
      const previous = groups.store.get(id)
      if (!previous.members.every(staying)) {
        await retireMembers(groups, {
          ...previous,
          members: previous.members.filter(staying),
          ...(previous.threads && {
            threads: previous.threads.map((thread) => ({
              ...thread,
              members: thread.members.filter(staying)
            }))
          })
        })
      }
    })
  }
}

/** Another room in the group: every current member on a fresh session, as a new chat starts. */
export function createBotGroupThread(
  groups: BotGroupRuntime,
  groupId: string
): Promise<{ group: BotGroup; threadId: string }> {
  return runKeyedSerializedOperation(groups.queues, groupId, async () => {
    const previous = groups.store.get(groupId)
    if (previous.members.length === 0) {
      throw new BotFailureError('groupEmptyBeforeThread')
    }
    const bots = requireGroupBots(
      groups,
      previous.members.map((member) => member.botId)
    )
    const permissions = newBotGroupSeatPermissions(groups.runtime)
    const members = await startMembers(groups, bots, permissions)
    const threadId = `bot-group-thread-${randomUUID()}`
    const group: BotGroup = {
      ...previous,
      threads: [...(previous.threads ?? []), { id: threadId, createdAt: Date.now(), members }]
    }
    try {
      groups.store.put(group)
    } catch (error) {
      await closeSessions(groups, members)
      throw error
    }
    permissions.save()
    groups.changed()
    return { group, threadId }
  })
}

/** Removes the room's rows first, so no queued turn is admitted while its sessions close. */
export function deleteBotGroup(
  groups: BotGroupRuntime,
  groupId: string,
  canDeletePicture = false
): Promise<void> {
  return runKeyedSerializedOperation(groups.queues, groupId, async () => {
    // An upload ahead of this deletion in the queue may have added a picture.
    let group!: BotGroup
    groups.store.transaction(() => {
      group = groups.store.get(groupId)
      if (group.avatar && !canDeletePicture) {
        throw new InvalidArgumentError(
          'Only a person using Orca can delete a group with a picture.'
        )
      }
      groups.store.deleteGroup(groupId)
    })
    groups.untrackHomeFolderId?.(group.folderWorkspaceId)
    publishMembershipRevocation(botGroupRoomMembers(group).flat())
    groups.changed()
    const removingPicture = removeBotGroupAvatar(group)
    try {
      await closeSessions(groups, botGroupRoomMembers(group).flat())
      await removeBotGroupHome(groups.runtime, group)
    } finally {
      await removingPicture
    }
  })
}

/** Saves `next` as the following revision; members it dropped keep their turns frozen as
 *  they stood, and their sessions close. A default that left falls back to mentions only. */
async function retireMembers(
  groups: BotGroupRuntime,
  next: BotGroup,
  joined?: NewBotGroupSeatPermissions,
  avatarPng?: Uint8Array | null
): Promise<BotGroup> {
  const previous = groups.store.get(next.id)
  const { replyMode } = next
  const group: BotGroup = {
    ...withFormerSessions(previous, next),
    revision: previous.revision + 1,
    replyMode:
      replyMode.kind === 'bot' && !next.members.some((member) => member.botId === replyMode.botId)
        ? { kind: 'mentions' }
        : replyMode
  }
  const kept = new Set(
    botGroupRoomMembers(group)
      .flat()
      .map((member) => member.sessionId)
  )
  const leaving = botGroupRoomMembers(previous)
    .flat()
    .filter((old) => !kept.has(old.sessionId))
  // Session journals can advance during file I/O. Stage the picture before freezing any turns.
  if (avatarPng) {
    await writeBotGroupAvatar(group, avatarPng)
  }
  const changed = group.avatar !== previous.avatar
  try {
    if (leaving.length === 0) {
      groups.store.put(group)
    } else {
      const leavingSessionIds = new Set(leaving.map((member) => member.sessionId))
      const reads = botChatReads(groups.runtime)
      const takesOver = groupTakesOver(groups, group.id)
      const frozen = new Map<string, BotGroupTurnStretch>()
      const leavingTurns = groups.store
        .messages(group.id, Number.MAX_SAFE_INTEGER)
        .flatMap((message) => message.turns.filter((turn) => leavingSessionIds.has(turn.sessionId)))
      for (const turn of leavingTurns) {
        // One turn per read, as the room reads it, so a long chat never has to fit one reply.
        const read = await reads.turnItems(turn.sessionId, [turn], undefined, takesOver)
        for (const [operationId, { items, ...continuation }] of read) {
          frozen.set(operationId, { ...continuation, items: frozenBotGroupTurnItems(items) })
        }
      }
      saveRemoval(groups, group, leavingSessionIds, frozen)
    }
  } catch (error) {
    if (changed && avatarPng) {
      await removeBotGroupAvatar(group)
    }
    throw error
  }
  joined?.save()
  if (leaving.length) {
    publishMembershipRevocation(leaving)
  }
  const removingPicture = changed && previous.avatar ? removeBotGroupAvatar(previous) : undefined
  try {
    if (leaving.length) {
      await closeSessions(groups, leaving)
    }
    groups.changed()
  } finally {
    // Keep the queue until unlink finishes: a later upload can reuse the same filename.
    await removingPicture
  }
  return group
}

function saveRemoval(
  groups: BotGroupRuntime,
  group: BotGroup,
  leavingSessionIds: ReadonlySet<string>,
  frozen: ReadonlyMap<string, BotGroupTurnStretch>
): void {
  groups.store.transaction(() => {
    groups.store.put(group)
    for (const message of groups.store.messages(group.id, Number.MAX_SAFE_INTEGER)) {
      const retired = message.turns.filter((turn) => leavingSessionIds.has(turn.sessionId))
      if (retired.length === 0) {
        continue
      }
      // A retired turn is owed nothing more, so its pending send goes with it.
      groups.store.delivered(retired.map((turn) => turn.operationId))
      groups.store.update({
        ...message,
        turns: message.turns.map((turn) => {
          if (!leavingSessionIds.has(turn.sessionId)) {
            return turn
          }
          // A turn posted after the reads was never read, so it freezes empty.
          const { items, ...continuation } = frozen.get(turn.operationId) ?? { items: [] }
          return { ...turn, ...continuation, revoked: true, frozenItems: items }
        })
      })
    }
  })
}

/** Each room remembers the sessions that left it, so its Session History rows still open it. */
function withFormerSessions(previous: BotGroup, next: BotGroup): BotGroup {
  type Room = Pick<BotGroup, 'members' | 'formerSessionIds'>
  const remember = <T extends Room>(room: T, before: Room | undefined): T => {
    const left = (before?.members ?? [])
      .map((member) => member.sessionId)
      .filter((sessionId) => !room.members.some((member) => member.sessionId === sessionId))
    return left.length === 0
      ? room
      : { ...room, formerSessionIds: [...(room.formerSessionIds ?? []), ...left] }
  }
  return {
    ...remember(next, previous),
    ...(next.threads && {
      threads: next.threads.map((thread) =>
        remember(
          thread,
          previous.threads?.find((entry) => entry.id === thread.id)
        )
      )
    })
  }
}
