import type { AutomationBotTarget } from '../../../shared/automations/automation-definition'
import { ORCA_AGENT_SESSION_ID_ENV } from '../../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import type { Bot } from '../../../shared/bot-types'
import { botHome } from '../../../shared/bots/bot-home-of'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'

/** True only when the session host is loaded and this chat's conversation record is gone.
 *  A closed chat keeps its record, so `botOfSession` can still resolve it. A missing host is
 *  not treated as gone: the named chat stays preferred until the store can answer. */
export function botAutomationNamedChatGone(sessionId: string): boolean {
  const store = getStructuredAgentSessionHost()?.deps?.store
  return Boolean(store && store.getConversation(sessionId) == null)
}

/** Session a bot automation precheck may act as: the named chat, else that person's Home.
 *  When the named chat was deleted and `homeIfGone` allows it, the run falls back to Home;
 *  the precheck injects that same Home so `orca slack` still resolves a bot session. */
export function botAutomationPrecheckSessionId(
  bot: Pick<Bot, 'chatSessionId' | 'shares' | 'shareViewer'>,
  target: Pick<AutomationBotTarget, 'chat' | 'home'>,
  namedChatGone = false
): string | null {
  const named = target.chat?.sessionId?.trim()
  if (named && !(namedChatGone && target.chat?.homeIfGone)) {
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
  const named = target.chat?.sessionId?.trim()
  const sessionId = botAutomationPrecheckSessionId(
    bot,
    target,
    named ? botAutomationNamedChatGone(named) : false
  )
  return sessionId ? { [ORCA_AGENT_SESSION_ID_ENV]: sessionId } : undefined
}
