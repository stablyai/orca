import type { AutomationBotTarget } from '../../../shared/automations/automation-definition'
import { ORCA_AGENT_SESSION_ID_ENV } from '../../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import type { Bot } from '../../../shared/bot-types'
import { botHome } from '../../../shared/bots/bot-home-of'

/** Session a bot automation precheck may act as: the named chat, else that person's Home. */
export function botAutomationPrecheckSessionId(
  bot: Pick<Bot, 'chatSessionId' | 'shares' | 'shareViewer'>,
  target: Pick<AutomationBotTarget, 'chat' | 'home'>
): string | null {
  const named = target.chat?.sessionId?.trim()
  if (named) {
    return named
  }
  const of = target.home ? ({ accountId: target.home } as const) : ('owner' as const)
  return botHome(bot, of)
}

/** Inject the bot chat into a local precheck so `orca slack` / `orca bot …` resolve without --bot. */
export function botAutomationPrecheckEnv(
  bot: Pick<Bot, 'chatSessionId' | 'shares' | 'shareViewer'>,
  target: Pick<AutomationBotTarget, 'chat' | 'home'>
): Record<string, string> | undefined {
  const sessionId = botAutomationPrecheckSessionId(bot, target)
  return sessionId ? { [ORCA_AGENT_SESSION_ID_ENV]: sessionId } : undefined
}
