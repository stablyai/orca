import { useMemo, useState } from 'react'
import { useAppStore } from '@/store/index'
import { useTranslate } from '@/i18n/use-translate'
import {
  useAgentPickerInventoryEntries,
  type AgentPickerInventorySource
} from '../../agent/agent-picker-inventory-source'
import { launchableCustomAgents } from '../../agent/launch-menu/custom-agent-menu-rows'
import { buildBotNewChatSearchOptions } from '../../bots/bot-new-chat-search-options'
import { useBotNewChatLaunch } from '../../bots/use-bot-new-chat-launch'
import type { BotNewChatAgent } from '../../../../../shared/bots/bot-agent-choices'
import type { Bot } from '../../../../../shared/bot-types'
import {
  buildAgentPickerLaunchOptions,
  buildCustomAgentLaunchOptions,
  type TabAgentLaunchOption
} from './tab-agent-launch-options'
import TabBarCreateEntry from './TabBarCreateEntry'
import type { TabBarCreateEntryProps } from './tab-create-entry-props'

type PickerEntryProps = Omit<TabBarCreateEntryProps, 'agentPickerEntries' | 'agentOptions'> & {
  inventory: AgentPickerInventorySource
  hideAgents?: boolean
}

// Subscribe inside the menu so inventory updates do not re-render the tab bar.
export function TabBarAgentPickerEntry({
  inventory,
  hideAgents = false,
  botHome = null,
  ...props
}: PickerEntryProps & {
  /** In a bot's home its chats take the agents' place: typing an agent's name finds its side chat.
   *  `agents` are the ones its + menu offers (a shared agent's are its owner's). */
  botHome?: { bot: Bot; agents: BotNewChatAgent[] } | null
}): React.JSX.Element {
  const entries = useAgentPickerInventoryEntries(inventory)
  const commandOverrides = useAppStore((state) => state.settings?.agentCmdOverrides)
  const customAgents = useAppStore((state) => state.settings?.customTuiAgents)
  const launchOptions = useMemo(() => {
    const rows = entries.flatMap((entry) => entry.rows)
    const runnable = entries.filter((entry) => entry.surfaces.includes('terminal'))
    return [
      ...buildAgentPickerLaunchOptions(entries, commandOverrides),
      ...buildCustomAgentLaunchOptions(
        launchableCustomAgents(
          customAgents,
          runnable.map((entry) => entry.agent),
          rows
        ),
        rows
      )
    ]
  }, [entries, commandOverrides, customAgents])
  if (botHome) {
    return <BotChatPickerEntry {...props} {...botHome} overrides={commandOverrides} />
  }
  return hideAgents ? (
    <TabBarCreateEntry {...props} />
  ) : (
    <TabBarCreateEntry {...props} agentPickerEntries={entries} agentOptions={launchOptions} />
  )
}

function BotChatPickerEntry({
  bot,
  agents,
  overrides,
  onLaunchAgentOption,
  ...props
}: Omit<PickerEntryProps, 'inventory' | 'hideAgents'> & {
  bot: Bot
  agents: BotNewChatAgent[]
  overrides: Partial<Record<TabAgentLaunchOption['agent'], string>> | undefined
}): React.JSX.Element {
  const t = useTranslate()
  const { startSideChat, newHomeChat } = useBotNewChatLaunch(bot, props.worktreeId)
  // The offered agents are a new array on every parent render; keep them until what
  // they say changes, so only a real inventory or availability change rebuilds the options.
  const agentsKey = agents
    .map(({ agent, unavailable }) => (unavailable ? `${agent}:${unavailable}` : agent))
    .join(',')
  const [offered, setOffered] = useState({ key: agentsKey, agents })
  if (offered.key !== agentsKey) {
    setOffered({ key: agentsKey, agents })
  }
  const agentOptions = useMemo(
    () => buildBotNewChatSearchOptions(bot, offered.agents, overrides, t),
    [bot, offered.agents, overrides, t]
  )
  const launch = (option: TabAgentLaunchOption): boolean | void | Promise<boolean> => {
    if (!option.botChat) {
      return onLaunchAgentOption?.(option)
    }
    if (option.botChat.home) {
      void newHomeChat()
    } else {
      startSideChat(option.botChat.agent)
    }
    return true
  }
  return <TabBarCreateEntry {...props} agentOptions={agentOptions} onLaunchAgentOption={launch} />
}
