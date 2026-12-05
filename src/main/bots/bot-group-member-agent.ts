// A room member's chat is started on the agent its bot was on when the room was made. Switching the
// bot's agent leaves that chat on the old agent, and the old agent keeps sending the old provider's
// model, so a room post comes back "Unknown model ID". Rebuild each room's member on the bot's agent.
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { Bot } from '../../shared/bot-types'
import type { BotGroup, BotGroupMember } from '../../shared/bots/bot-group'
import { botGroupRoom, indexBotGroupJournal } from '../../shared/bots/bot-group'
import { runKeyedSerializedOperation } from '../../shared/concurrency/keyed-serialized-operations'
import { closeMemberChat } from './bot-mail-chat'
import { requireStructuredHost, startBotSession } from './bot-chat-session'
import type { BotGroupRuntime } from './bot-group-runtime'

/** The room a member chat talks in, as the store holds it now. */
type Room = { groupId: string; threadId: string | undefined; expectedSessionId?: string }

/**
 * Rebuilds each of `bot`'s room member chats after its agent changed: one new chat per room on its
 * current agent and launch, swapped in where the old one was. A bot in no room starts no chat and
 * closes none. Other members keep their chats and their turns; a room's history survives the swap,
 * since a turn keeps the operation and worker ids it ran under.
 */
export async function rebuildGroupMembersForAgent(
  groups: BotGroupRuntime,
  bot: Bot,
  rooms: readonly Room[] = roomsNeedingAgent(groups, bot.id)
): Promise<void> {
  const readSavedBot = (): Bot | undefined =>
    groups.runtime.bots.list().find(({ id }) => id === bot.id)
  const failures: Error[] = []
  for (const { groupId, threadId, expectedSessionId } of rooms) {
    try {
      await runKeyedSerializedOperation(groups.queues, groupId, async () => {
        let saved = readSavedBot()
        while (saved?.agent === bot.agent) {
          const changed = await replaceRoomMember(
            groups,
            groupId,
            threadId,
            saved,
            readSavedBot,
            expectedSessionId
          )
          if (changed !== 'launchChanged') {
            return
          }
          saved = readSavedBot()
        }
      })
    } catch (cause) {
      failures.push(new Error(`Could not replace member in room ${threadId ?? groupId}`, { cause }))
    }
  }
  if (failures.length > 0) {
    throw new AggregateError(failures, 'Could not replace the bot in every room')
  }
}

function* savedMembers(saved: readonly BotGroup[]) {
  for (const group of saved) {
    for (const threadId of [undefined, ...(group.threads ?? []).map((thread) => thread.id)]) {
      for (const member of botGroupRoom(group, threadId).members) {
        yield { groupId: group.id, threadId, member }
      }
    }
  }
}

export function roomsNeedingAgent(groups: BotGroupRuntime, botId: string): Room[] {
  const rooms: Room[] = []
  for (const { groupId, threadId, member } of savedMembers(groups.store.list())) {
    if (member.botId === botId) {
      rooms.push({ groupId, threadId })
    }
  }
  return rooms
}

/** A failed switch leaves the old chat on disk. Its stored provider identifies it after restart. */
export async function retryMismatchedGroupMembers(groups: BotGroupRuntime): Promise<void> {
  const saved = groups.store.list()
  if (!saved.length) {
    return
  }
  const host = await requireStructuredHost(groups.runtime)
  if (host.deps.store.readOnly) {
    return
  }
  const bots = new Map(groups.runtime.bots.list().map((bot) => [bot.id, bot]))
  const failures: unknown[] = []
  for (const { groupId, threadId, member } of savedMembers(saved)) {
    const bot = bots.get(member.botId)
    const record = host.deps.store.getConversation(member.sessionId)
    if (bot && record?.provider && record.provider !== bot.agent) {
      try {
        await rebuildGroupMembersForAgent(groups, bot, [
          { groupId, threadId, expectedSessionId: member.sessionId }
        ])
      } catch (error) {
        failures.push(error)
      }
    }
  }
  if (failures.length) {
    throw new AggregateError(failures, 'Could not recover every room member agent')
  }
}

/** `previous` with `botId`'s member in one room replaced by `member`: the old session joins the
 *  room's former ones, and no other member, thread or record changes. */
export function withSwappedBotGroupMember(
  previous: BotGroup,
  threadId: string | undefined,
  botId: string,
  member: BotGroupMember
): BotGroup {
  const swap = <T extends Pick<BotGroup, 'members' | 'formerSessionIds'>>(room: T): T => {
    const replaced = room.members.find((entry) => entry.botId === botId)
    if (!replaced || replaced.sessionId === member.sessionId) {
      return room
    }
    return {
      ...room,
      members: room.members.map((entry) =>
        entry.sessionId === replaced.sessionId
          ? {
              ...entry,
              ...member,
              automationSessionIds: [...(entry.automationSessionIds ?? []), entry.sessionId]
            }
          : entry
      ),
      formerSessionIds: [...(room.formerSessionIds ?? []), replaced.sessionId]
    }
  }
  return threadId === undefined
    ? { ...previous, ...swap(previous), revision: previous.revision + 1 }
    : {
        ...previous,
        threads: previous.threads?.map((thread) =>
          thread.id === threadId ? swap(thread) : thread
        ),
        revision: previous.revision + 1
      }
}

/** Replaces a bot's member in one room with the chat it now runs on, as a membership change does:
 *  the old chat's turns are frozen as they stood, its pending send goes, and the room remembers the
 *  session so its history rows still open. Other members and the room's other records are untouched. */
async function replaceRoomMember(
  groups: BotGroupRuntime,
  groupId: string,
  threadId: string | undefined,
  bot: Bot,
  readSavedBot: () => Bot | undefined,
  expectedSessionId?: string
): Promise<'launchChanged' | void> {
  const previous = groups.store.get(groupId)
  const room =
    threadId === undefined ? previous : previous.threads?.find((thread) => thread.id === threadId)
  const replaced = room?.members.find((entry) => entry.botId === bot.id)
  if (!replaced || (expectedSessionId !== undefined && replaced.sessionId !== expectedSessionId)) {
    return
  }
  const member = {
    botId: bot.id,
    sessionId: `bot-group-member-${randomUUID()}`
  }
  let installed = false
  try {
    await startBotSession(groups.runtime, bot, {
      sessionId: member.sessionId,
      background: true
    })
    const next = withSwappedBotGroupMember(previous, threadId, member.botId, member)
    const leaving = replaced.sessionId
    const host = await requireStructuredHost(groups.runtime)
    const messages = groups.store.messages(groupId, Number.MAX_SAFE_INTEGER)
    const operationIds = messages.flatMap((message) =>
      message.turns.flatMap((turn) => (turn.sessionId === leaving ? [turn.operationId] : []))
    )
    const { snapshot } = await (await host.journalReads(leaving)).operationWindow({ operationIds })
    const frozen = indexBotGroupJournal(snapshot)
    const saved = readSavedBot()
    if (saved?.agent !== bot.agent) {
      return
    }
    if (
      !isDeepStrictEqual(saved.launch, bot.launch) ||
      saved.permissionMode !== bot.permissionMode
    ) {
      return 'launchChanged'
    }
    groups.store.transaction(() => {
      groups.store.put(next)
      for (const message of groups.store.messages(groupId, Number.MAX_SAFE_INTEGER)) {
        const retired = message.turns.filter((turn) => turn.sessionId === leaving)
        if (retired.length === 0) {
          continue
        }
        // A retired turn is owed nothing more, so its pending send goes with it.
        groups.store.delivered(retired.map((turn) => turn.operationId))
        groups.store.update({
          ...message,
          turns: message.turns.map((turn) =>
            turn.sessionId === leaving
              ? {
                  ...turn,
                  revoked: true,
                  frozenItems: frozen(turn.operationId, turn.workerDispatchIds)
                }
              : turn
          )
        })
      }
    })
    installed = true
    groups.named(next)
    await closeMemberChat(groups.runtime, replaced).catch(() => undefined)
    groups.changed(groupId)
  } finally {
    if (!installed) {
      await closeMemberChat(groups.runtime, member).catch(() => undefined)
    }
  }
}
