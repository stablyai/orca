import React from 'react'
import { DropdownMenuLabel } from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { botTarget } from '@/lib/bot-hosts'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import { isBotAgent, type Bot } from '../../../../shared/bot-types'
import { AgentInstallOffers } from '../agent/AgentInstallOffers'
import { AgentLaunchPickerMenu } from '../agent/AgentLaunchPickerMenu'
import type { AgentPickerMenuLaunch } from '../agent/AgentLaunchPickerMenuRow'
import type { NewTabAgentMenuModel } from '../agent/launch-menu/new-tab-agent-menu-model'
import { isAgentMenuZeroReady } from '../../../../shared/agent-launch/picker/agent-launch-picker-listing'
import {
  agentPickerEntriesFromRows,
  type AgentPickerEntry
} from '../../../../shared/agent-launch/picker/agent-launch-picker'
import type { NewTabAgentMenuRow } from '../../../../shared/agent-launch/picker/agent-launch-picker-rows'
import { AgentMenuLoadingRows } from '../agent/launch-menu/AgentMenuItems'
import { useBotNewChatLaunch } from './use-bot-new-chat-launch'
import {
  botChatRows,
  hostBotSideChatAgents,
  type BotNewChatAgent
} from '../../../../shared/bots/bot-agent-choices'

/** A bot home's side-chat agents as the workspace + menu lists agents, the bot's own as the default.
 *  A shared bot's chats run on its owner's computer, so they are the agents its owner's menu offers. */
export function botSideChatEntries(
  bot: Pick<Bot, 'agent'>,
  model: NewTabAgentMenuModel,
  shared: { ownerAgents: readonly BotNewChatAgent[] | null } | null
): AgentPickerEntry[] {
  const rows: NewTabAgentMenuRow[] = shared
    ? hostBotSideChatAgents(bot, shared.ownerAgents).map(({ agent, unavailable }) =>
        unavailable
          ? { kind: 'chat-unavailable', agent, reason: unavailable }
          : { kind: 'chat', agent }
      )
    : model.state === 'settled'
      ? botChatRows(model.rows)
      : []
  return agentPickerEntriesFromRows(
    rows,
    [],
    () => ({ terminal: {}, structured: {} }),
    getAgentLabel,
    bot.agent
  )
}

/** The + menu's side-chat agents in a bot's home, in the workspace + menu's rows. The menu's search
 *  field keeps focus on open; while it holds a query the same chats are search results instead. */
export function BotNewChatMenuItems({
  bot,
  entries,
  teammate,
  workspaceId,
  model,
  runLaunch
}: {
  bot: Bot
  entries: AgentPickerEntry[]
  teammate: boolean
  workspaceId?: string
  model?: NewTabAgentMenuModel
  runLaunch?: AgentPickerMenuLaunch
}): React.JSX.Element {
  const t = useTranslate()
  const { startSideChat } = useBotNewChatLaunch(bot, workspaceId)
  if (!teammate && model?.state === 'loading') {
    return <AgentMenuLoadingRows count={model.placeholderCount} variant="create" />
  }
  if (entries.length === 0 || (!teammate && isAgentMenuZeroReady(model))) {
    return (
      <AgentInstallOffers
        hostTarget={teammate ? null : botTarget(bot)}
        model={teammate ? undefined : model}
        runLaunch={teammate ? undefined : runLaunch}
        hideAgentSettings
        variant="create"
      />
    )
  }
  return (
    <>
      <DropdownMenuLabel variant="create">
        <span className="min-w-0 truncate font-medium">{bot.name}</span>
        <span className="shrink-0 whitespace-nowrap opacity-75">
          · {t('bots.sideChats', 'Side chats')}
        </span>
      </DropdownMenuLabel>
      <AgentLaunchPickerMenu
        entries={entries}
        setupDisabled
        hideSearch
        value={{ agent: bot.agent, surface: 'chat', choices: {} }}
        runLaunch={(row) => {
          if (isBotAgent(row.agent)) {
            startSideChat(row.agent)
          }
        }}
      />
    </>
  )
}
