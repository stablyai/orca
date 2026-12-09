import { withFormerSessions } from './bot-group-former-sessions'
import { BotFailureError } from '../../shared/bots/bot-failure-copy'
import { randomUUID } from 'node:crypto'
import type { z } from 'zod'
import {
  botGroupRoomMembers,
  type BotGroup,
  type BotGroupCreate,
  type BotGroupMember,
  type BotGroupUpdate
} from '../../shared/bots/bot-group'
import { indexFrozenBotGroupJournal } from './bot-group-frozen-turn-items'
import type { Bot } from '../../shared/bot-types'
import { runKeyedSerializedOperation } from '../../shared/concurrency/keyed-serialized-operations'
import { startBotSession } from './bot-chat-session'
import type { BotGroupRuntime } from './bot-group-runtime'
import * as remote from './bot-group-remote'
import { publishMembershipRevocation } from './bot-group-membership-revocation'
import { botRemovalInProgress } from './bot-group-removal'
import {
  closeSessions,
  stopRetiringMembers,
  runRetirementAwareGroupOperation
} from './bot-group-retiring'
import { removeBotGroupHome } from './bot-home-workspace'

/** The bots behind these ids, refusing duplicates and bots this host cannot run in a room. */
export function requireGroupBots(groups: BotGroupRuntime, ids: readonly string[]): Bot[] {
  groups.runtime.bots.assertEnabled()
  if (new Set(ids).size !== ids.length) {
    throw new BotFailureError('groupBotTwice')
  }
  return ids.map((id) => {
    const bot = groups.runtime.bots.list().find((bot) => bot.id === id)
    if (!bot || botRemovalInProgress(groups, id)) {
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
  const members = await startMembers(groups, bots)
  let home: Awaited<ReturnType<typeof groups.runtime.bots.createGroupHome>> | null = null
  try {
    home = await groups.runtime.bots.createGroupHome(input.name, bots[0].agent)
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
    requireGroupBots(groups, input.botIds)
    groups.store.put(group)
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
  return runRetirementAwareGroupOperation(groups, input.groupId, async () => {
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
    try {
      if (joiningBots.length > 0) {
        for (const _room of botGroupRoomMembers(previous)) {
          joining.push(await startMembers(groups, joiningBots))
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
      return await retireMembers(groups, {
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
      })
    } catch (error) {
      await closeSessions(groups, joining.flat())
      throw error
    }
  })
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
    const members = await startMembers(
      groups,
      requireGroupBots(
        groups,
        previous.members.map((member) => member.botId)
      )
    )
    const threadId = `bot-group-thread-${randomUUID()}`
    const group: BotGroup = {
      ...previous,
      threads: [...(previous.threads ?? []), { id: threadId, createdAt: Date.now(), members }]
    }
    try {
      requireGroupBots(
        groups,
        previous.members.map((member) => member.botId)
      )
      groups.store.put(group)
    } catch (error) {
      await closeSessions(groups, members)
      throw error
    }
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
export async function retireMembers(
  groups: BotGroupRuntime,
  next: BotGroup,
  verify?: () => void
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
    verify?.()
    groups.store.put(group)
    groups.changed()
    return group
  }
  verify?.()
  const host = await stopRetiringMembers(groups, previous, leaving)
  const frozen = new Map<string, ReturnType<typeof indexFrozenBotGroupJournal>>()
  const messages = groups.store.messages(group.id, Number.MAX_SAFE_INTEGER)
  for (const { sessionId } of leaving) {
    // Only the turns the member ran in this room, and the rows that place them.
    const operationIds = messages.flatMap((message) =>
      message.turns.flatMap((turn) => (turn.sessionId === sessionId ? [turn.operationId] : []))
    )
    const { snapshot } = await (
      await host.journalReads(sessionId)
    ).operationWindow({ operationIds })
    frozen.set(sessionId, indexFrozenBotGroupJournal(snapshot))
  }
  verify?.()
  groups.store.transaction(() => {
    groups.store.put(group)
    for (const message of groups.store.messages(group.id, Number.MAX_SAFE_INTEGER)) {
      const retired = message.turns.filter((turn) => frozen.has(turn.sessionId))
      if (retired.length === 0) {
        continue
      }
      // A retired turn is owed nothing more, so its pending send goes with it.
      groups.store.delivered(retired.map((turn) => turn.operationId))
      groups.store.update({
        ...message,
        turns: message.turns.map((turn) => {
          const read = frozen.get(turn.sessionId)
          return read
            ? {
                ...turn,
                revoked: true,
                frozenItems: read(turn.operationId, turn.workerDispatchIds)
              }
            : turn
        })
      })
    }
  })
  publishMembershipRevocation(leaving)
  await closeSessions(groups, leaving, true)
  groups.changed()
  return group
}

/** One background native session per bot; if any fails to start, the others close. */
export async function startMembers(
  groups: BotGroupRuntime,
  bots: readonly Bot[]
): Promise<BotGroupMember[]> {
  const started = await Promise.allSettled(
    bots.map(async (bot) => ({
      botId: bot.id,
      agent: bot.agent,
      sessionId: await startBotSession(groups.runtime, bot, {
        sessionId: `bot-group-member-${randomUUID()}`,
        background: true
      })
    }))
  )
  const members = started.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []))
  const failed = started.find((result) => result.status === 'rejected')
  if (failed) {
    await closeSessions(groups, members)
    throw failed.reason
  }
  return members
}
