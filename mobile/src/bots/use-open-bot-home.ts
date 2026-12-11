import { useCallback } from 'react'
import { chatPaneKey } from '../../../src/shared/agent-session/view/chat-pane-address'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../src/shared/execution-host/execution-host'
import { useOpenMobileSession } from '../session/use-open-mobile-session'
import { useRpcClientContext } from '../transport/connection/client-context'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { scopeRpcClientToExecutionHost } from '../worktree/execution-hosts/execution-host-scoped-rpc-client'
import { botHomeWorktreeId, ensureBotHomeChat, type HostBot } from './host-bots-read'
import { Alert } from 'react-native'
import { botItemPaneKey } from '../../../src/shared/bots/bot-notification-pane-keys'
import { translate } from '../i18n/mobile-i18n'
import { botLinkUnreachableLine } from './bot-link-copy'
import { getUiIntlLocale } from '../i18n/ui-intl-locale'
import { readBotItemNumberTarget } from './items/bot-item-number-open'

/** Where a bot runs: the paired computer that reaches it, and the server it relays, if any. */
export type BotHomePlace = { pairedHostId: string; executionHost: ExecutionHostId }

/** The route to a computer: its paired host's client, scoped to the server it relays. */
export function botPlaceClient(paired: RpcClient, place: BotHomePlace): RpcClient {
  return place.executionHost === LOCAL_EXECUTION_HOST_ID
    ? paired
    : scopeRpcClientToExecutionHost(paired, place.executionHost)
}

type OpenBotHomeOptions = {
  homeDraft?: string
  current?: () => boolean
  item?: number
  /** A pane already running in the bot home (one a row previewed): open it instead of ensuring Home Chat. */
  paneKey?: string
  /** The bots the computer lists, for an item another of them owns; one it doesn't list isn't there. */
  hostBots?: readonly HostBot[]
}

/** Opens a bot's Home on its paired computer's screen, on its Home Chat whatever tab was last
 *  shown; the host starts that chat first, which never fails the open. `homeDraft` lands in that
 *  chat's composer. `item`: the bot's item with that number opens on its page instead. `current`
 *  false by the time the host answers drops the open. `standalone` opens it in place of that
 *  computer's list, for Home, whose bot lists span computers. */
export function useOpenBotHome({ standalone = false } = {}): (
  place: BotHomePlace,
  bot: HostBot,
  options?: OpenBotHomeOptions
) => void {
  const openMobileSession = useOpenMobileSession()
  const clients = useRpcClientContext()
  return useCallback(
    (place: BotHomePlace, bot: HostBot, options: OpenBotHomeOptions = {}) => {
      const { homeDraft, current, item, paneKey, hostBots = [] } = options
      const openHome = (homeChatId?: string | null, itemUid?: string, home: HostBot = bot) =>
        openMobileSession({
          hostId: place.pairedHostId,
          worktreeId: botHomeWorktreeId(home),
          name: home.name,
          ...(itemUid
            ? { paneKey: botItemPaneKey(itemUid) }
            : homeChatId
              ? { paneKey: chatPaneKey(homeChatId) }
              : {}),
          standalone,
          ...(homeDraft ? { homeDraft } : {}),
          ...(place.executionHost === LOCAL_EXECUTION_HOST_ID
            ? {}
            : { executionHost: place.executionHost })
        })
      if (paneKey !== undefined && item === undefined) {
        openMobileSession({
          hostId: place.pairedHostId,
          worktreeId: botHomeWorktreeId(bot),
          name: bot.name,
          paneKey,
          standalone,
          ...(place.executionHost === LOCAL_EXECUTION_HOST_ID
            ? {}
            : { executionHost: place.executionHost })
        })
        return
      }
      const client = clients
        .getAllClients()
        .find((entry) => entry.hostId === place.pairedHostId)?.client
      if (!client) {
        // An item is read on its computer; Home Chat would be the wrong place to land.
        if (item !== undefined) {
          Alert.alert(botLinkUnreachableLine(translate, [], getUiIntlLocale()))
          return
        }
        openHome()
        return
      }
      const scoped = botPlaceClient(client, place)
      if (item !== undefined) {
        void readBotItemNumberTarget(scoped, item, bot, () => hostBots, translate).then(
          (target) => {
            if (current?.() === false) {
              return
            }
            if (target.kind === 'failed') {
              Alert.alert(target.line)
              return
            }
            openHome(null, target.uid, target.panel)
          }
        )
        return
      }
      void ensureBotHomeChat(scoped, bot.id).then(({ sessionId }) => {
        if (current?.() !== false) {
          openHome(sessionId)
        }
      })
    },
    [clients, openMobileSession, standalone]
  )
}
