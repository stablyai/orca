// This desktop's own Orca account creates a paired computer's bot's app, from a one-time code.
import { botSlackCalls } from '@/lib/bot-connector-host-calls'
import { refreshBotSlack } from '@/lib/bot-slack-state'
import type { Bot } from '../../../../../shared/bot-types'
import {
  BOT_SLACK_DESKTOP_ERRORS,
  type BotSlackResult,
  type ConnectorBotSlackAppResponse
} from '../../../../../shared/connector-bot-slack-contract'
import type { BotSlackSetupStep } from './slack-setup-step'

/** The app to install, or the step that says why there is none. */
export async function handOffSlackApp(
  bot: Bot,
  teamId: string
): Promise<ConnectorBotSlackAppResponse | BotSlackSetupStep> {
  const host = botSlackCalls(bot.hostId)
  const code = await host.handOff({ botId: bot.id, teamId })
  // Spent by this desktop's own Orca account, from this window only.
  // A rejected bridge call is a plain failure, so the spinner always ends.
  const app = code.ok
    ? await window.api.slackHandOff
        .redeem({ code: code.value.code })
        .catch((): BotSlackResult<ConnectorBotSlackAppResponse> => ({
          ok: false,
          error: BOT_SLACK_DESKTOP_ERRORS.failed
        }))
    : code
  if (!app.ok) {
    // Installed meanwhile (by anyone): the dialog shows it, with who can ask.
    if (app.error === 'already_installed') {
      void refreshBotSlack(bot)
      return { kind: 'installed', teamId }
    }
    // The server turned out to be on this desktop's own account: today's paste flow.
    if (app.error === 'same_account') {
      return { kind: 'token', reconnect: false, error: null }
    }
    return app.error === 'grant_expired' && code.ok
      ? { kind: 'token', reconnect: true, error: null, teamId, mine: true }
      : {
          kind: 'failed',
          code: app.error,
          teamId,
          handOff: true,
          local: code.ok || undefined,
          detail: app.detail
        }
  }
  // The host records the app as its own cloud reads it; the install goes on either way.
  await host.adoptApp({ botId: bot.id, teamId })
  return app.value
}
