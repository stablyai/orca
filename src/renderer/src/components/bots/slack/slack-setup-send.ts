import { botSlackCalls } from '@/lib/bot-connector-host-calls'
import { readBotSlack } from '@/lib/bots/connectors/bot-slack-state'
import type { Bot } from '#shared/bot-types'
import { settleSlackSetup } from '#shared/bots/slack-orca-setup'
import type { SlackSetUpOptions } from '@/components/bots/slack/slack-setup-step'

/** Asks the bot's host for its app in that workspace, until the answer settles. */
export function sendSlackSetup(
  bot: Bot,
  teamId: string,
  { sharedAccountId, only, unasked, orca, press }: SlackSetUpOptions,
  waiting: { current: () => boolean; onAdding: () => void }
): ReturnType<typeof settleSlackSetup> {
  const host = botSlackCalls(bot.hostId)
  const viaOrca = { viaOrca: true, adminRequest: press === 'ask' ? 'send' : 'offer' } as const
  const args = { botId: bot.id, teamId, ...(only ? {} : viaOrca) }
  const known = readBotSlack(bot)
  const before = known.status === 'ready' ? known.slack : null
  return settleSlackSetup(
    teamId,
    () =>
      sharedAccountId
        ? host.setUpAppForAccount({ ...args, expectedAccountId: sharedAccountId })
        : host.setUpApp(args),
    { before, orca, ...waiting, unasked, press }
  )
}
