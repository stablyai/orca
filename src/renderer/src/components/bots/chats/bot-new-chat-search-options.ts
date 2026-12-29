import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { Bot } from '../../../../../shared/bot-types'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import type { BotNewChatAgent } from '../../../../../shared/bots/settings/bot-agent-choices'
import { chatUnavailableLabel } from '../../agent/launch-menu/agent-menu-row-presentation'
import {
  BOT_CHAT_OPTION_ID_PREFIX,
  buildTabAgentLaunchOptions,
  type TabAgentLaunchOption
} from '../../tab-bar/create-entry/tab-agent-launch-options'
import { botAgentLabel } from '../core/bot-presentation'

function searchAliases(label: string): string[] {
  const normalized = label.trim().toLowerCase()
  return [normalized, normalized.replace(/[\s_-]+/g, '')]
}

/** A bot home's chats as + menu search results. Side chats always show; the Home Chat only when
 *  `includeHomeChat` is on, since it starts a fresh Home rather than a side chat. */
export function buildBotNewChatSearchOptions(
  bot: Bot,
  agents: readonly BotNewChatAgent[],
  commandOverrides: Partial<Record<TuiAgent, string>> = {},
  t: Translate = translate,
  includeHomeChat = false
): TabAgentLaunchOption[] {
  const homeLabel = t('bots.newHomeChat.action', 'New Home Chat')
  const home: TabAgentLaunchOption | null = includeHomeChat
    ? {
        agent: bot.agent,
        id: `${BOT_CHAT_OPTION_ID_PREFIX}home`,
        label: homeLabel,
        aliases: searchAliases(homeLabel),
        botChat: { bot, agent: bot.agent, home: true }
      }
    : null
  const sideChatAliases = searchAliases(t('bots.sideChats', 'Side chats'))
  const sideChats = agents.map(({ agent, unavailable }): TabAgentLaunchOption => {
    const label = botAgentLabel(agent)
    // The agent's own names and command, as in other workspaces, plus the section's words.
    const agentAliases = buildTabAgentLaunchOptions([agent], commandOverrides)[0]?.aliases ?? []
    return {
      agent,
      id: `${BOT_CHAT_OPTION_ID_PREFIX}${agent}`,
      label,
      aliases: [...new Set([...agentAliases, ...searchAliases(label), ...sideChatAliases])],
      ...(unavailable ? { disabled: true, reason: chatUnavailableLabel(unavailable, t) } : {}),
      botChat: { bot, agent }
    }
  })
  return home ? [home, ...sideChats] : sideChats
}
