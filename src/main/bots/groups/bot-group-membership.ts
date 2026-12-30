import type { BotController } from '../core/bot-controller'
import { BotFailureError } from '../../../shared/bots/core/bot-failure-copy'
import { randomUUID } from 'node:crypto'
import type { z } from 'zod'
import {
  botGroupRoomMembers,
  type BotGroup,
  type BotGroupCreate,
  type BotGroupMember,
  type BotGroupNewThread,
  type BotGroupUpdate
} from '../../../shared/bots/groups/bot-group'
import { frozenBotGroupTurnItems } from './bot-group-frozen-turn-items'
import { journalSqlReads } from '../../native-chat/agent-session-journal/journal-sql-reads'
import { requireStructuredHost } from '../chats/bot-chat-session'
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
    const botIds = input.botIds ?? previous.members.map(({ botId }) => botId)
    const bots = requireGroupBots(groups, botIds)
    const remoteMembers = remote.resolveRemoteMembers(groups, bots, input, previous, computers)
    const joiningBots = bots.filter(
      (bot) => !previous.members.some((member) => member.botId === bot.id)
    )
    // Keep the roster index aligned without giving new or returning bots access to past main chats.
    const joining: BotGroupMember[][] = []
    const permissions = newBotGroupSeatPermissions(groups.runtime)
    try {
      if (joiningBots.length > 0) {
        joining.push(await startMembers(groups, joiningBots, permissions))
        for (const thread of previous.threads ?? []) {
          joining.push(
            thread.archivedMain ? [] : await startMembers(groups, joiningBots, permissions)
          )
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
      return await retireMembers(groups, next, permissions)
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

// Automation targets are stored outside the room transaction and follow a seat's session ID.
function requireUnboundMain(groups: BotGroupRuntime, group: BotGroup): void {
  const seats = new Set(group.members.map((member) => member.sessionId))
  const bound = groups.runtime.parts.commands.automations
    .list()
    .find(({ bot }) => bot?.runsIn === 'chat' && bot.chat && seats.has(bot.chat.sessionId))
  if (bound) {
    throw new BotFailureError('groupMainHasAutomation', { name: bound.name })
  }
}

/** The old seats keep their sessions and work links. Do not move a running room or an
 *  outstanding send: delivery may already have captured the main room as its destination. */
async function requireIdleMain(groups: BotGroupRuntime, group: BotGroup) {
  const inMain = (post: { groupId: string; threadId?: string } | null) =>
    post?.groupId === group.id && !post.threadId
  if (
    groups.store.pending().some(({ message }) => inMain(message)) ||
    [...groups.deliveries].some((id) => inMain(groups.store.operationMessage(id)))
  ) {
    throw new BotFailureError('groupMainBusy')
  }
  const host = await requireStructuredHost(groups.runtime, { refuseDuringShutdown: true })
  for (const { sessionId } of group.members) {
    const reads = journalSqlReads(host.deps.journalDatabase.readers, sessionId)
    const work = await host.currentWork(sessionId)
    // A send that left the group outbox can still be waiting in the member's own queue.
    const queue = await reads.queue({ kind: 'list', facts: { reopenFloor: null } })
    if (
      work?.working() ||
      work?.hasActionablePrompt() ||
      queue.kind !== 'list' ||
      queue.cards.length ||
      (await reads.pendingSubmissions()).length
    ) {
      throw new BotFailureError('groupMainBusy')
    }
  }
  for (const { sessionId } of group.members) {
    const status = host.readStatusSummary(sessionId)
    const work = host.publishedWork(sessionId)
    if (
      work?.working ||
      work?.actionablePrompts.length ||
      host.hasChildWorkOpen(sessionId) ||
      status?.awaitsAnswer ||
      status?.usageLimitContinue
    ) {
      throw new BotFailureError('groupMainBusy')
    }
  }
}

/** Start fresh in a new thread, or put the existing main room there and start fresh in main. */
export function createBotGroupThread(
  groups: BotGroupRuntime,
  groupId: string,
  archiveMain?: z.infer<typeof BotGroupNewThread>['archiveMain']
): Promise<{ group: BotGroup; threadId: string }> {
  return runKeyedSerializedOperation(groups.queues, groupId, async () => {
    const previous = groups.store.get(groupId)
    if (archiveMain) {
      if (previous.revision !== archiveMain.revision) {
        throw new BotFailureError('groupChanged')
      }
      if (previous.remoteMembers?.length) {
        throw new BotFailureError('groupLocalOnly')
      }
      requireUnboundMain(groups, previous)
      await requireIdleMain(groups, previous)
    }
    if (previous.members.length === 0) {
      throw new BotFailureError('groupEmptyBeforeThread')
    }
    const bots = requireGroupBots(
      groups,
      previous.members.map((member) => member.botId)
    )
    const permissions = newBotGroupSeatPermissions(groups.runtime)
    const members = await startMembers(groups, bots, permissions)
    // The previous main keeps its own storage key as its tab ID on every later rotation.
    const threadId =
      archiveMain && previous.mainRooms
        ? previous.mainRooms.current
        : `bot-group-thread-${randomUUID()}`
    const { formerSessionIds, ...main } = previous
    const threads = previous.threads ?? []
    let group: BotGroup
    try {
      if (archiveMain) {
        await requireIdleMain(groups, previous)
        requireUnboundMain(groups, previous)
        // Recovery compares reply end times with the switch, including replies during the check.
        group = {
          ...main,
          revision: previous.revision + 1,
          mainRooms: {
            initial: previous.mainRooms?.initial ?? threadId,
            current: `bot-group-thread-${randomUUID()}`
          },
          members,
          threads: [
            ...threads,
            {
              id: threadId,
              createdAt: Date.now(),
              archivedMain: true,
              title: archiveMain.title,
              members: previous.members,
              ...(formerSessionIds && { formerSessionIds })
            }
          ]
        }
      } else {
        const thread = { id: threadId, createdAt: Date.now(), members }
        group = { ...previous, threads: [...threads, thread] }
      }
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
export function deleteBotGroup(groups: BotGroupRuntime, groupId: string): Promise<void> {
  return runKeyedSerializedOperation(groups.queues, groupId, async () => {
    const group = groups.store.get(groupId)
    groups.store.deleteGroup(groupId)
    groups.untrackHomeFolderId?.(group.folderWorkspaceId)
    publishMembershipRevocation(botGroupRoomMembers(group).flat())
    groups.changed()
    await closeSessions(groups, botGroupRoomMembers(group).flat())
    await removeBotGroupHome(groups.runtime, group)
  })
}

/** Saves `next` as the following revision; members it dropped keep their turns frozen as
 *  they stood, and their sessions close. A default that left falls back to mentions only. */
async function retireMembers(
  groups: BotGroupRuntime,
  next: BotGroup,
  joined?: NewBotGroupSeatPermissions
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
  if (leaving.length === 0) {
    groups.store.put(group)
    joined?.save()
    groups.changed()
    return group
  }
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
  joined?.save()
  publishMembershipRevocation(leaving)
  await closeSessions(groups, leaving)
  groups.changed()
  return group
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
