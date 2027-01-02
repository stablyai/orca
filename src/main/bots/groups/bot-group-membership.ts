import type { BotController } from '../core/bot-controller'
import { BotFailureError } from '../../../shared/bots/core/bot-failure-copy'
import { randomUUID } from 'node:crypto'
import type { z } from 'zod'
import {
  botGroupRoomMembers,
  type BotGroup,
  type BotGroupCreate,
  type BotGroupDeleteThread,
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
import { heldGroupMail } from './bot-group-runtime-registry'
import * as remote from './bot-group-remote'
import { closeSessions, closeThreadSessions, startMembers } from './bot-group-member-sessions'
import { publishMembershipRevocation } from './bot-group-membership-revocation'
import { closeGroupRoomTabs } from './bot-group-room-tabs'
import { removeBotGroupHome } from '../workspaces/bot-home-workspace'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'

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

/** A bot that is gone leaves every room as a membership removal would. `isGone`: false once it is back, and
 *  may have joined a room again. */
export async function removeBotFromGroups(
  groups: BotGroupRuntime,
  botId: string,
  isGone: () => boolean = () => true
): Promise<void> {
  const staying = (member: BotGroupMember) => member.botId !== botId
  for (const { id } of groups.store.list({ strict: true })) {
    await runKeyedSerializedOperation(groups.queues, id, async () => {
      const previous = groups.store.get(id)
      if (isGone() && !previous.members.every(staying)) {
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

function assertNoOpenDispatchInThread(
  groups: BotGroupRuntime,
  sessionIds: readonly string[]
): void {
  const host = getStructuredAgentSessionHost()
  for (const sessionId of sessionIds) {
    const record = host?.deps.store.getRecord(sessionId)
    if (record && host?.deps.hasOpenDispatch?.(record) === true) {
      throw new BotFailureError('groupThreadWorkerOwed')
    }
  }
  if (groups.store.hasActiveDispatch(sessionIds)) {
    throw new BotFailureError('groupThreadWorkerOwed')
  }
}

/** Permanently deletes one thread of a group, leaving the group, main room, and other threads intact. */
export function deleteBotGroupThread(
  groups: BotGroupRuntime,
  input: z.infer<typeof BotGroupDeleteThread>
): Promise<BotGroup> {
  return runKeyedSerializedOperation(groups.queues, input.groupId, async () => {
    const previous = groups.store.get(input.groupId)
    if (input.threadId === previous.id) {
      throw new BotFailureError('groupMainRoomCannotDelete')
    }
    const thread = previous.threads?.find((entry) => entry.id === input.threadId)
    if (!thread) {
      throw new BotFailureError('groupThreadGone')
    }
    const sessionIds = [
      ...new Set([
        ...thread.members.map((member) => member.sessionId),
        ...(thread.formerSessionIds ?? [])
      ])
    ]
    await groups.runtime.parts.chatHost?.ensureStructuredAgentSessionHost().catch(() => undefined)
    assertNoOpenDispatchInThread(groups, sessionIds)
    const endDeletion = groups.beginThreadDeletion(previous.id, input.threadId, sessionIds)
    try {
      // Prove every member and former chat stopped before removing the thread, keeping failures retryable.
      await closeThreadSessions(groups, thread)
      assertNoOpenDispatchInThread(groups, sessionIds)
      const remainingThreads = (previous.threads ?? []).filter(
        (entry) => entry.id !== input.threadId
      )
      const { threads: _threads, ...withoutThreads } = previous
      const next: BotGroup =
        remainingThreads.length > 0
          ? { ...withoutThreads, threads: remainingThreads }
          : withoutThreads
      const { deletedOperationIds, deletedRemoteAskIds } = groups.store.deleteThread(
        next,
        input.threadId
      )
      for (const operationId of deletedOperationIds) {
        groups.mailTurnChecks.delete(operationId)
      }
      const held = groups.db ? heldGroupMail.get(groups.db) : undefined
      if (held) {
        for (const sessionId of sessionIds) {
          held.delete(sessionId)
        }
      }
      // Post-commit cleanup is best-effort so transient failures cannot reject a committed delete or skip later steps.
      if (deletedRemoteAskIds.length > 0 && groups.db) {
        try {
          groups.db.botGroups.retireDeletedBotGroupThreadMail(
            groups.db,
            previous.id,
            deletedRemoteAskIds
          )
        } catch (error) {
          console.warn('[bot-groups] retiring deleted thread mail failed', error)
        }
      }
      try {
        publishMembershipRevocation(sessionIds.map((sessionId) => ({ botId: '', sessionId })))
      } catch (error) {
        console.warn('[bot-groups] publishing deleted thread membership revocation failed', error)
      }
      try {
        groups.changed(previous.id)
      } catch (error) {
        console.warn('[bot-groups] notifying deleted thread change failed', error)
      }
      try {
        await closeGroupRoomTabs(groups, previous, input.threadId)
      } catch (error) {
        console.warn('[bot-groups] closing deleted thread tabs failed', error)
      }
      return next
    } finally {
      endDeletion()
    }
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
