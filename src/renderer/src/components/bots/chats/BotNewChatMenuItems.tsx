import React from 'react'
import {
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator
} from '@/components/ui/dropdown-menu'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { useTranslate } from '@/i18n/use-translate'
import { botTarget } from '@/lib/bot-hosts'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { Bot } from '../../../../../shared/bot-types'
import { AgentInstallOffers } from '../../agent/AgentInstallOffers'
import type { AgentPickerMenuLaunch } from '../../agent/AgentLaunchPickerMenuRow'
import { AgentPickerResultsScroller } from '../../agent/AgentPickerResultsScroller'
import type { NewTabAgentMenuModel } from '@/lib/agent-session/launch/new-tab/new-tab-agent-menu-model'
import { isAgentMenuZeroReady } from '../../../../../shared/agent-launch/picker/agent-launch-picker-listing'
import { chatUnavailableLabel } from '../../agent/launch-menu/agent-menu-row-presentation'
import { AgentMenuLoadingRows } from '../../agent/launch-menu/AgentMenuItems'
import { BotAgentAvatar } from '../avatars/BotAgentAvatar'
import { botAgentLabel } from '../core/bot-presentation'
import { recomputeOn } from '@/lib/recompute-on'
import { useHostAgentCatalogRevision } from '@/runtime/native-chat/agent-catalogs/use-host-structured-agent'
import { useBotNewChatLaunch } from './use-bot-new-chat-launch'
import type { BotHomeOffers } from '../../../../../shared/bots/settings/bot-agent-choices'

/** The + menu's side-chat agent items in a bot's home, as far as `offers` has them, plus a New
 *  Home Chat entry once Settings › Bots's `showNewHomeChatEntry` is on. The menu's search field
 *  keeps focus on open; while it holds a query the same chats are search results instead
 *  (`buildBotNewChatSearchOptions`). */
export function BotNewChatMenuItems({
  bot,
  offers,
  workspaceId,
  groupId,
  model,
  runLaunch
}: {
  bot: Bot
  offers: BotHomeOffers
  workspaceId?: string
  groupId?: string
  model?: NewTabAgentMenuModel
  runLaunch?: AgentPickerMenuLaunch
}): React.JSX.Element {
  const t = useTranslate()
  const { revision, statuses } = useHostAgentCatalogRevision(bot.hostId)
  const { startSideChat, newHomeChat } = useBotNewChatLaunch(bot, workspaceId, groupId)
  const showNewHomeChat = useAppStoreKey('settings')?.showNewHomeChatEntry === true

  const entries = offers.agents
  const isTeammate = offers.workspaceTabs !== 'all'
  const loading = !isTeammate && model?.state === 'loading'
  const hasReady = !(isTeammate ? false : isAgentMenuZeroReady(model)) && entries.length > 0
  const homeEntry = showNewHomeChat ? (
    <>
      <DropdownMenuItem
        variant="create"
        onSelect={() => void newHomeChat()}
        onKeyDown={sendTypingToSearch}
      >
        <BotAgentAvatar bot={bot} agent={bot.agent} />
        <span className="min-w-0 flex-1 truncate">
          {t('bots.newHomeChat.action', 'New Home Chat')}
        </span>
        <span className="font-normal text-muted-foreground">
          {t('bots.newHomeChat.hint', 'starts fresh')}
        </span>
      </DropdownMenuItem>
      <DropdownMenuSeparator />
    </>
  ) : null
  if (loading) {
    return (
      <>
        {homeEntry}
        <AgentMenuLoadingRows count={model.placeholderCount} variant="create" />
      </>
    )
  }
  if (!hasReady) {
    return (
      <>
        {homeEntry}
        <AgentInstallOffers
          hostTarget={isTeammate ? null : botTarget(bot)}
          model={isTeammate ? undefined : model}
          runLaunch={isTeammate ? undefined : runLaunch}
          hideAgentSettings
          variant="create"
        />
      </>
    )
  }
  return (
    <>
      {homeEntry}
      <DropdownMenuLabel variant="create">
        <span className="min-w-0 truncate font-medium">{bot.name}</span>
        <span className="shrink-0 whitespace-nowrap opacity-75">
          · {t('bots.sideChats', 'Side chats')}
        </span>
      </DropdownMenuLabel>
      <AgentPickerResultsScroller>
        <div>
          {entries.map(({ agent, unavailable }) => {
            const label = recomputeOn([revision, statuses], () =>
              botAgentLabel(agent, bot.hostId, statuses)
            )
            const fullLabel = t('bots.newChatWithAgent', 'New chat with {{name}} · {{agent}}', {
              name: bot.name,
              agent: label
            })
            const icon = (
              <span className="flex size-4 shrink-0 items-center justify-center" aria-hidden="true">
                <AgentIcon
                  agent={agent}
                  executionHostId={bot.hostId}
                  size={14}
                  className="size-3.5 text-current"
                />
              </span>
            )
            return unavailable ? (
              <DropdownMenuItem
                key={agent}
                variant="create"
                disabled
                aria-label={`${fullLabel} · ${chatUnavailableLabel(unavailable)}`}
                title={fullLabel}
              >
                {icon}
                <span className="min-w-0 flex-1 truncate">{label}</span>
                <span className="shrink-0 whitespace-nowrap font-normal text-muted-foreground">
                  {chatUnavailableLabel(unavailable)}
                </span>
              </DropdownMenuItem>
            ) : (
              <DropdownMenuItem
                key={agent}
                variant="create"
                onSelect={() => startSideChat(agent)}
                onKeyDown={sendTypingToSearch}
                aria-label={fullLabel}
                title={fullLabel}
              >
                {icon}
                <span className="min-w-0 flex-1 truncate">{label}</span>
              </DropdownMenuItem>
            )
          })}
        </div>
      </AgentPickerResultsScroller>
    </>
  )
}

/** Typing still searches: the keystroke goes to the menu's search field, not the menu's typeahead. */
function sendTypingToSearch(event: React.KeyboardEvent<HTMLDivElement>): void {
  const search = event.currentTarget.closest('[role="menu"]')?.querySelector('input')
  if (
    search &&
    event.key.length === 1 &&
    event.key !== ' ' &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.altKey
  ) {
    event.stopPropagation()
    search.focus()
  }
}
