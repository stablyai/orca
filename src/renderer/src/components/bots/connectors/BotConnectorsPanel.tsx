import React from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { BotConnectorsSection } from '../../settings/bots/BotConnectorsSection'
import { useBotForWorkspace } from '@/lib/bots/workspaces/bot-workspace'
import { useOwnedBot } from '../chats/use-bot-chat-follow'
import { useBotHostOffline } from '@/lib/bot-host-views'
import { useBotHostHas } from '@/lib/bot-host-status'
import { BOTS_SHARE_CONNECTOR_ACTIONS_CAPABILITY } from '../../../../../shared/bot-runtime-capabilities'
import { botRefKey } from '@/lib/bot-hosts'
import { useSharedBotHostOf } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import type { Bot } from '../../../../../shared/bot-types'

/** The bot page's Connectors tab: the same list as Settings › Bots › Connectors. */
export default function BotConnectorsPanel(): React.JSX.Element | null {
  const workspaceId = useAppStoreKey('activeWorktreeId')
  const hostId = useAppStoreKey('activeWorkspaceExecutionHostId') ?? undefined
  const ownedBot = useOwnedBot()
  const bot = useBotForWorkspace(workspaceId, hostId) ?? ownedBot
  return bot ? <BotConnectorsPanelBody key={botRefKey(bot)} bot={bot} /> : null
}

function BotConnectorsPanelBody({ bot }: { bot: Bot }): React.JSX.Element {
  // Its server is down: the list stays as last read, with its actions off until it's back. A teammate
  // changes a shared agent's connectors as its owner does, unless its host is too old to let them.
  const offline = useBotHostOffline(bot.hostId)
  const actionsAllowed = useBotHostHas(bot.hostId, BOTS_SHARE_CONNECTOR_ACTIONS_CAPABILITY)
  const readOnly = useSharedBotHostOf(bot.hostId) !== null && !actionsAllowed
  return (
    <div className="scrollbar-sleek @container/connectors-panel flex min-h-0 flex-1 flex-col overflow-y-auto px-2 py-3">
      <fieldset disabled={offline || readOnly} className="contents">
        <BotConnectorsSection bot={bot} readOnly={readOnly} />
      </fieldset>
    </div>
  )
}
