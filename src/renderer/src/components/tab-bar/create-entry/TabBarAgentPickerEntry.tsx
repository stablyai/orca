import { useMemo, useState } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import {
  useAgentPickerInventoryEntries,
  type AgentPickerInventorySource
} from '../../agent/agent-picker-inventory-source'
import { useAgentPickerEntriesWithCopies } from '../../agent/launch-menu/AgentCopyMenuItems'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { buildBotNewChatSearchOptions } from '../../bots/chats/bot-new-chat-search-options'
import { botNewChatLaunch } from '../../bots/chats/use-bot-new-chat-launch'
import type { BotNewChatAgent } from '../../../../../shared/bots/settings/bot-agent-choices'
import type { Bot } from '../../../../../shared/bot-types'
import type { NewTabAgentMenuRow } from '#shared/agent-launch/picker/agent-launch-picker-rows'
import {
  buildAgentPickerLaunchOptions,
  buildTabAgentLaunchOptionsFromRows,
  type TabAgentLaunchOption
} from './tab-agent-launch-options'
import TabBarCreateEntry from './TabBarCreateEntry'
import type { TabBarCreateEntryProps } from './tab-create-entry-props'

type PickerEntryProps = Omit<TabBarCreateEntryProps, 'agentPickerEntries' | 'agentOptions'> & {
  inventory: AgentPickerInventorySource
  customAgentRows?: readonly NewTabAgentMenuRow[]
  hideAgents?: boolean
}

// Subscribe inside the menu so inventory updates do not re-render the tab bar.
export function TabBarAgentPickerEntry({
  inventory,
  detectedIds = null,
  customAgentRows,
  hideAgents = false,
  botHome = null,
  ...props
}: PickerEntryProps & {
  /** Detected CLIs, for the copies listed after their base agents. */
  detectedIds?: readonly TuiAgent[] | null
  /** In a bot's home its chats take the agents' place: typing an agent's name finds its side chat.
   *  `agents` are the ones its + menu offers (a shared agent's are its owner's). */
  botHome?: { bot: Bot; agents: BotNewChatAgent[] } | null
}): React.JSX.Element {
  const t = useTranslate()
  const entries = useAgentPickerEntriesWithCopies(
    useAgentPickerInventoryEntries(inventory),
    detectedIds
  )
  const commandOverrides = useAppStoreKey('settings', (settings) => settings?.agentCmdOverrides)
  const launchOptions = useMemo(() => {
    const builtIn = buildAgentPickerLaunchOptions(entries, commandOverrides, t)
    if (!customAgentRows?.length) {
      return builtIn
    }
    const seen = new Set(builtIn.map((option) => option.id ?? option.agent))
    const custom = buildTabAgentLaunchOptionsFromRows(customAgentRows, commandOverrides, t).filter(
      (option) => !seen.has(option.id ?? option.agent)
    )
    return custom.length > 0 ? [...builtIn, ...custom] : builtIn
  }, [entries, customAgentRows, commandOverrides, t])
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
  const { startSideChat } = botNewChatLaunch(bot, props.worktreeId, props.groupId)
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
    startSideChat(option.botChat.agent)
    return true
  }
  return <TabBarCreateEntry {...props} agentOptions={agentOptions} onLaunchAgentOption={launch} />
}
