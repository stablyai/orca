// Local bot Slack app record writes, guarded against concurrent account switches and replacements.
import {
  BOT_SLACK_DESKTOP_ERRORS,
  type BotSlackResult
} from '../../../../shared/connector-bot-slack-contract'
import {
  botSlackApps,
  type Bot,
  type BotSlackApp,
  type BotSlackLink
} from '../../../../shared/bot-types'
import { CONNECT_ACCOUNT_CHANGED } from '../../../../shared/connectors/connector-cloud-contract'
import type { OrcaRuntimeService } from '../../orca-runtime'

function nextSlackApps(bot: Pick<Bot, 'slack' | 'slackApps'>, set: BotSlackApp): BotSlackApp[] {
  const apps = botSlackApps(bot)
  return apps.some((app) => app.teamId === set.teamId)
    ? apps.map((app) => (app.teamId === set.teamId ? { ...app, ...set } : app))
    : [...apps, set]
}

export type SlackRecordChange =
  | { set: BotSlackApp }
  | {
      remove: string | undefined
      expected: readonly BotSlackLink[]
      account: string | null
      accountChanged: () => boolean
    }

export async function recordSlack(
  runtime: Pick<OrcaRuntimeService, 'bots'>,
  botId: string,
  change: SlackRecordChange
): Promise<BotSlackResult<undefined>> {
  let error: string | undefined
  try {
    await runtime.bots.update(botId, (bot) => {
      if ('remove' in change) {
        if (change.accountChanged()) {
          error = CONNECT_ACCOUNT_CHANGED
          return null
        }
        const apps = botSlackApps(bot)
        const next = apps.filter((app) => {
          if (change.remove !== undefined && app.teamId !== change.remove) {
            return true
          }
          const inSnapshot = change.expected.some(
            (saved) =>
              saved.teamId === app.teamId &&
              saved.appId === app.appId &&
              (saved.ownerUserId ?? change.account) === (app.ownerUserId ?? change.account)
          )
          if (!inSnapshot) {
            error = BOT_SLACK_DESKTOP_ERRORS.failed
          }
          return !inSnapshot
        })
        return next.length === apps.length ? null : { slackApps: next }
      }
      return { slackApps: nextSlackApps(bot, change.set) }
    })
  } catch (cause) {
    if (!(cause instanceof Error && cause.message === 'bot_not_found')) {
      console.error('Failed to record the bot’s Slack app:', cause)
      error = BOT_SLACK_DESKTOP_ERRORS.failed
    }
  }
  return error === undefined ? { ok: true, value: undefined } : { ok: false, error }
}
