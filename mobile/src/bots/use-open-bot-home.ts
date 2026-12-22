import { useCallback } from 'react'
import { useNavigation } from 'expo-router'
import { chatPaneKey } from '../../../src/shared/agent-session/view/chat-pane-address'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../src/shared/execution-host/execution-host'
import {
  mobileSessionAccessTarget,
  mobileSessionItemsListTarget
} from '../session/mobile-session-item-target'
import { useOpenMobileSession } from '../session/use-open-mobile-session'
import { useRpcClientContext } from '../transport/connection/client-context'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { scopeRpcClientToExecutionHost } from '../worktree/execution-hosts/execution-host-scoped-rpc-client'
import type { PhoneBot } from './host-bots-operations'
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
  accessRequestId?: string
  /** Opens on the bot's Items list, as Feed's line for a bot with several asks does. */
  itemsList?: boolean
  /** An existing pane in the bot's home (such as the side chat or thread a row previewed); opens it directly without ensuring Home Chat. */
  paneKey?: string
  /** With `paneKey` or `accessRequestId`: opens only that, so its Back returns here past the bot. */
  itemOnly?: boolean
  /** The bots the computer lists, for an item another of them owns; one it doesn't list isn't there. */
  hostBots?: readonly HostBot[]
}

/** `chatSessionId`: its Home Chat as last listed, when the caller holds it. */
type OpenedBot = HostBot & Partial<Pick<PhoneBot, 'chatSessionId'>>

/** Opens a bot's Home on its paired computer's screen, on its Home Chat whatever tab was last
 *  shown; the host starts that chat first, which never fails the open. `paneKey` opens an existing
 *  pane in that Home directly (such as a previewed side chat or thread) without ensuring Home Chat.
 *  `homeDraft` lands in Home Chat's composer. `item`: the bot's item with that number opens on its
 *  page instead. `current` false by the time the host answers drops the open. `standalone` opens
 *  it in place of that computer's list, for Home, whose bot lists span computers; a Home Chat Home
 *  already lists opens before the host answers, which then moves it only if that chat was replaced. */
export function useOpenBotHome({ standalone = false } = {}): (
  place: BotHomePlace,
  bot: OpenedBot,
  options?: OpenBotHomeOptions
) => void {
  const openMobileSession = useOpenMobileSession()
  const navigation = useNavigation()
  const clients = useRpcClientContext()
  return useCallback(
    (place: BotHomePlace, bot: OpenedBot, options: OpenBotHomeOptions = {}) => {
      const {
        homeDraft,
        current,
        item,
        accessRequestId,
        itemsList,
        paneKey,
        itemOnly,
        hostBots = []
      } = options
      const openHome = (targetPaneKey?: string | null, itemUid?: string, home: HostBot = bot) =>
        openMobileSession({
          hostId: place.pairedHostId,
          worktreeId: botHomeWorktreeId(home),
          name: home.name,
          ...(itemUid
            ? { paneKey: botItemPaneKey(itemUid) }
            : targetPaneKey
              ? { paneKey: targetPaneKey }
              : {}),
          standalone,
          ...(accessRequestId
            ? { botItem: mobileSessionAccessTarget(accessRequestId) }
            : itemsList
              ? { botItem: mobileSessionItemsListTarget() }
              : {}),
          ...(homeDraft ? { homeDraft } : {}),
          ...(itemOnly ? { itemOnly } : {}),
          ...(place.executionHost === LOCAL_EXECUTION_HOST_ID
            ? {}
            : { executionHost: place.executionHost })
        })
      if ((accessRequestId || itemsList || paneKey) && item === undefined && !homeDraft) {
        if (current?.() !== false) {
          openHome(paneKey)
        }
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
      const listed = standalone && !homeDraft ? bot.chatSessionId : null
      if (listed) {
        if (current?.() === false) {
          return
        }
        openHome(chatPaneKey(listed))
        // Back on the opener, the person may have gone elsewhere: a late answer must not pull them back.
        let left = false
        const unsubscribe = navigation.addListener('focus', () => {
          left = true
        })
        void ensureBotHomeChat(scoped, bot.id).then(({ sessionId }) => {
          unsubscribe()
          if (sessionId && sessionId !== listed && !left && current?.() !== false) {
            openHome(chatPaneKey(sessionId))
          }
        })
        return
      }
      void ensureBotHomeChat(scoped, bot.id).then(({ sessionId }) => {
        if (current?.() !== false) {
          openHome(sessionId ? chatPaneKey(sessionId) : null)
        }
      })
    },
    [clients, navigation, openMobileSession, standalone]
  )
}
