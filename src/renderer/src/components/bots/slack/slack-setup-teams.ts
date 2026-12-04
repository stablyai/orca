import { readHostBots } from '@/lib/bot-catalog'
import { readSharedBotHostAccount } from '@/lib/bot-host-orca-account'
import { readBotSlack, slackTeamState } from '@/lib/bot-slack-state'
import type { Bot } from '../../../../../shared/bot-types'
import { otherSlackTeams } from '../../../../../shared/bots/bot-slack-setup-teams'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'

/** Prefer the bot's own host. The desktop can supply candidates only for the same account. */
export async function setupTeams(
  bot: Bot,
  named: string | undefined
): Promise<{ teamIds: string[]; sharedAccountId?: string }> {
  const teamIds = named ? [named] : otherSlackTeams(readHostBots(bot.hostId), bot)
  if (teamIds.length || bot.hostId === LOCAL_EXECUTION_HOST_ID) {
    return { teamIds }
  }
  const desktopTeams = () =>
    otherSlackTeams(readHostBots(LOCAL_EXECUTION_HOST_ID), {
      slack: bot.slack,
      slackApps: bot.slackApps
    })
  if (!desktopTeams().length) {
    return { teamIds }
  }
  const sharedAccountId = await readSharedBotHostAccount(bot.hostId)
  const hostTeams = otherSlackTeams(readHostBots(bot.hostId), bot)
  return hostTeams.length || !sharedAccountId
    ? { teamIds: hostTeams }
    : { teamIds: desktopTeams(), sharedAccountId }
}

/** Whether the bot's own app was made in `teamId`, as its last-read Slack state says. */
export function slackAppMadeIn(bot: Bot, teamId: string): boolean {
  const view = readBotSlack(bot)
  return view.status === 'ready' && slackTeamState(view.slack, teamId).state !== 'not_created'
}
