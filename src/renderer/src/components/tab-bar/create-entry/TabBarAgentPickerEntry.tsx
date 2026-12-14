import { useMemo } from 'react'
import { useAppStore } from '@/store/index'
import { useTranslate } from '@/i18n/use-translate'
import {
  useAgentPickerInventoryEntries,
  type AgentPickerInventorySource
} from '../../agent/agent-picker-inventory-source'
import { useBotNewChatLaunch } from '../../bots/use-bot-new-chat-launch'
import { isBotAgent, type Bot } from '../../../../../shared/bot-types'
import type { AgentPickerEntry } from '../../../../../shared/agent-launch/picker/agent-launch-picker'
import {
  agentMenuRowSupportsChat,
  type NewTabAgentMenuRow
} from '../../../../../shared/agent-launch/picker/agent-launch-picker-rows'
import {
  buildAgentPickerLaunchOptions,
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
   *  `entries` are the ones its + menu lists (a shared agent's are its owner's). */
  botHome?: { bot: Bot; entries: readonly AgentPickerEntry[] } | null
}): React.JSX.Element {
  const entries = useAgentPickerInventoryEntries(inventory)
  const commandOverrides = useAppStore((state) => state.settings?.agentCmdOverrides)
  const launchOptions = useMemo(
    () => buildAgentPickerLaunchOptions(entries, commandOverrides),
    [entries, commandOverrides]
  )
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
  entries,
  overrides,
  onLaunchAgentOption,
  ...props
}: Omit<PickerEntryProps, 'inventory' | 'hideAgents'> & {
  bot: Bot
  entries: readonly AgentPickerEntry[]
  overrides: Partial<Record<TabAgentLaunchOption['agent'], string>> | undefined
}): React.JSX.Element {
  const t = useTranslate()
  const { startSideChat } = useBotNewChatLaunch(bot, props.worktreeId)
  // A side chat takes only an agent, so its results open no model setup (no `pickerEntry`).
  const agentOptions = useMemo(
    () =>
      buildAgentPickerLaunchOptions(entries, overrides, t, botChatResultRow).flatMap((option) =>
        isBotAgent(option.agent)
          ? [{ ...option, pickerEntry: undefined, botChat: { bot, agent: option.agent } }]
          : []
      ),
    [bot, entries, overrides, t]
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

/** A side chat is a chat: its result is the agent's chat row, or why it has none. */
function botChatResultRow(entry: AgentPickerEntry): NewTabAgentMenuRow | undefined {
  return (
    entry.rows.find(agentMenuRowSupportsChat) ??
    entry.rows.find((row) => row.kind === 'chat-unavailable')
  )
}
