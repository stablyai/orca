import type { AutomationBotTarget } from '#shared/automations/automation-definition'
import { ORCA_AGENT_SESSION_ID_ENV } from '#shared/agent-session/lifecycle/launch/agent-session-caller-env'
import type { Bot } from '#shared/bot-types'
import { botHome, type BotHomeOf } from '#shared/bots/chats/bot-home-of'
import { botOfHomeWorkspace } from '#shared/bots/workspaces/bot-homes'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'

/** Whose Home a precheck may act from; null when that person is not on record. Throws when they no
 *  longer have the bot. */
export type BotPrecheckHomeOf = (
  bot: Pick<Bot, 'id' | 'shares'>,
  target: Pick<AutomationBotTarget, 'chat' | 'home'>
) => BotHomeOf | null

type PrecheckBot = Pick<
  Bot,
  'id' | 'chatSessionId' | 'shares' | 'shareViewer' | 'folderWorkspaceId'
>

/** The bot chat a local precheck runs as, so `orca slack` / `orca bot …` resolve without --bot. */
export function botAutomationPrecheckEnv(
  bot: PrecheckBot,
  target: Pick<AutomationBotTarget, 'chat' | 'home'>,
  homeOf: BotPrecheckHomeOf
): Record<string, string> | undefined {
  const sessionId = precheckSessionId(bot, target, homeOf)
  return sessionId ? { [ORCA_AGENT_SESSION_ID_ENV]: sessionId } : undefined
}

function precheckSessionId(
  bot: PrecheckBot,
  target: Pick<AutomationBotTarget, 'chat' | 'home'>,
  homeOf: BotPrecheckHomeOf
): string | null {
  // Read for every target: it refuses a person who lost the bot.
  const home = homeOf(bot, target)
  if (target.chat) {
    const { sessionId, homeIfGone } = target.chat
    const store = getStructuredAgentSessionHost()?.deps.store
    const conversation = store?.getConversation(sessionId)
    // Without a loaded store the chat is unknown, not gone.
    if (!store || conversation || !homeIfGone) {
      return botOfHomeWorkspace([bot], conversation?.location.workspaceId) ? sessionId : null
    }
  }
  return home && botHome(bot, home)
}
