// The native sessions behind a group's seats: one per bot in each room.
import { randomUUID } from 'node:crypto'
import type { Bot } from '../../../shared/bot-types'
import type { BotGroupMember } from '../../../shared/bots/groups/bot-group'
import { startBotSession } from '../chats/bot-chat-session'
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
      return { botId: bot.id, agent: bot.agent, sessionId }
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
