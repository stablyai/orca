// The native sessions behind a group's seats: one per bot in each room.
import { randomUUID } from 'node:crypto'
import type { Bot } from '#shared/bot-types'
import type { BotGroupMember, BotGroupThread } from '#shared/bots/groups/bot-group'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { closeStructuredAgentSessionChild } from '../../runtime/agent-session/lifecycle/structured-agent-session-close'
import { startBotSession } from '../chats/bot-chat-session'
import { botOfSession } from '../chats/bot-session-tabs'
import type { BotGroupRuntime } from './bot-group-runtime'
import type { NewBotGroupSeatPermissions } from '../workspaces/bot-home-permission-sync'
import { closeMemberChat } from '../chats/bot-mail-chat'

/** One background native session per bot; if any fails to start, the others close. */
export async function startMembers(
  groups: BotGroupRuntime,
  bots: readonly Bot[],
  permissions: NewBotGroupSeatPermissions
): Promise<BotGroupMember[]> {
  const started = await Promise.allSettled(
    bots.map(async (bot) => {
      const sessionId = await startBotSession(groups.runtime, bot, {
        sessionId: `bot-group-member-${randomUUID()}`,
        background: true
      })
      permissions.record(bot, sessionId)
      return { botId: bot.id, sessionId }
    })
  )
  const members = started.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []))
  const failed = started.find((result) => result.status === 'rejected')
  if (failed) {
    await closeSessions(groups, members)
    throw failed.reason
  }
  return members
}

export const closeSessions = async (
  groups: BotGroupRuntime,
  sessions: readonly BotGroupMember[]
) => {
  // Settled, so one session that will not close never leaves the others open.
  await Promise.allSettled(sessions.map((member) => closeMemberChat(groups.runtime, member)))
}

/** Closes every current member session of a deleted thread, plus any former session still open. */
export const closeThreadSessions = async (
  groups: BotGroupRuntime,
  thread: Pick<BotGroupThread, 'members' | 'formerSessionIds'>
): Promise<void> => {
  const memberIds = new Set(thread.members.map((member) => member.sessionId))
  const formerIds = (thread.formerSessionIds ?? []).filter((id) => !memberIds.has(id))
  const host = getStructuredAgentSessionHost()
  const records = groups.runtime.parts.bots?.records
  const formerTasks = formerIds.map(async (sessionId) => {
    const bot = records ? botOfSession(records, sessionId, host) : null
    if (bot) {
      await closeMemberChat(groups.runtime, { botId: bot.id, sessionId })
      return
    }
    if (host && (host.hasSession(sessionId) || host.reads.agentStarting(sessionId))) {
      await closeStructuredAgentSessionChild(sessionId, {
        evictedBy: 'bot-group-member-close',
        runtime: groups.runtime,
        skipBotHandover: true
      })
    }
  })
  await Promise.allSettled([
    ...thread.members.map((member) => closeMemberChat(groups.runtime, member)),
    ...formerTasks
  ])
}
