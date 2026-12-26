import { LogicalClientCutoverError } from '../../transport/connection/logical-client-cutover-error'
import { useCallback } from 'react'
import { peerBoundRpcClient } from '../../worktree/execution-hosts/peer-bound-rpc-client'
import { chatPaneKey } from '../../../../src/shared/agent-session/view/chat-pane-address'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'
import {
  mobileSessionAccessTarget,
  mobileSessionItemsListTarget
} from '../../session/mobile-session-item-target'
import { useOpenMobileSession } from '../../session/use-open-mobile-session'
import { useRpcClientContext } from '../../transport/connection/client-context'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { scopeRpcClientToExecutionHost } from '../../worktree/execution-hosts/execution-host-scoped-rpc-client'
import {
  botHomeWorktreeId,
  ensureBotHomeChat,
  hostBotsKey,
  type BotHomeSource,
  type HostBot
} from '../core/host-bots-read'
import { BOT_SETTINGS_OPEN_PANE_KEY, botSettingsPaneKey } from '../items/bot-items-page-host'
import { Alert } from 'react-native'
import { botItemPaneKey } from '../../../../src/shared/bots/chats/bot-notification-pane-keys'
import { translate } from '../../i18n/mobile-i18n'
import { botLinkUnreachableLine } from '../links/bot-link-copy'
import { getUiIntlLocale } from '../../i18n/ui-intl-locale'
import { readBotItemNumberTarget } from '../items/bot-item-number-open'

/** Where a bot runs: the paired computer that reaches it, and the server it relays, if any. */
export type BotHomePlace = { pairedHostId: string; executionHost: ExecutionHostId; peer?: string }

/** The route to a computer: its paired host's client, scoped to the server it relays. */
export function botPlaceClient(paired: RpcClient, place: BotHomePlace): RpcClient {
  return place.executionHost === LOCAL_EXECUTION_HOST_ID
    ? paired
    : scopeRpcClientToExecutionHost(paired, place.executionHost)
}

type OpenBotHomeOptions = {
  source?: BotHomeSource
  homeDraft?: string
  current?: () => boolean
  item?: number
  accessRequestId?: string
  /** Opens on the bot's Items list, as Feed's line for a bot with several asks does. */
  itemsList?: boolean
  /** An existing pane in the bot's home (such as the side chat or thread a row previewed); opens it directly without ensuring Home Chat.
   *  BOT_SETTINGS_OPEN_PANE_KEY opens the bot's settings over Home Chat instead. */
  paneKey?: string
  /** With `paneKey` or `accessRequestId`: opens only that, so its Back returns here past the bot. */
  itemOnly?: boolean
  /** The bots the computer lists, for an item another of them owns; one it doesn't list isn't there. */
  hostBots?: readonly HostBot[]
}

// The host can answer late; a newer open from any screen (Home's row, a Feed ask) drops the one still waiting.
let openSeq = 0

/** Opens a bot's Home on its paired computer's screen, on its Home Chat whatever tab was last
 *  shown; the host starts that chat first, which never fails the open. `paneKey` opens an existing
 *  pane in that Home directly (such as a previewed side chat or thread) without ensuring Home Chat.
 *  `homeDraft` lands in Home Chat's composer. `item`: the bot's item with that number opens on its
 *  page instead. `current` false by the time the host answers drops the open. `standalone` opens
 *  it in place of that computer's list, for Home, whose bot lists span computers. */
export function useOpenBotHome({ standalone = false } = {}): (
  place: BotHomePlace,
  bot: HostBot,
  options?: OpenBotHomeOptions
) => void {
  const openMobileSession = useOpenMobileSession()
  const clients = useRpcClientContext()
  return useCallback(
    (place: BotHomePlace, bot: HostBot, options: OpenBotHomeOptions = {}) => {
      const {
        homeDraft,
        source,
        item,
        accessRequestId,
        itemsList,
        paneKey,
        itemOnly,
        hostBots = []
      } = options
      const seq = ++openSeq
      const current = () => openSeq === seq && options.current?.() !== false
      const openHome = (targetPaneKey?: string | null, itemUid?: string, home: HostBot = bot) =>
        openMobileSession({
          hostId: place.pairedHostId,
          expectedBotRuntimeId: source?.runtimeId,
          expectedBotSourceId: source?.sourceId,
          expectedPeerFingerprint: place.peer,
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
      const settings = paneKey === BOT_SETTINGS_OPEN_PANE_KEY
      if (
        (accessRequestId || itemsList || (paneKey && !settings)) &&
        item === undefined &&
        !homeDraft
      ) {
        if (current()) {
          openHome(paneKey)
        }
        return
      }
      const client = clients.getExistingClient(place.pairedHostId)
      if (!client) {
        // An item is read on its computer; Home Chat would be the wrong place to land.
        if (item !== undefined || source) {
          Alert.alert(botLinkUnreachableLine(translate, [], getUiIntlLocale()))
          return
        }
        openHome(settings ? paneKey : null)
        return
      }
      const server = botPlaceClient(client, place)
      const scoped = place.peer ? peerBoundRpcClient(server, place.peer) : server
      if (item !== undefined) {
        const hostKey = hostBotsKey(place.pairedHostId, place.executionHost)
        void readBotItemNumberTarget(scoped, hostKey, item, bot, () => hostBots, translate).then(
          (target) => {
            if (!current()) {
              return
            }
            if (target.kind === 'failed') {
              Alert.alert(target.line)
              return
            }
            target.seed()
            openHome(null, target.uid, target.panel)
          }
        )
        return
      }
      const connected = () =>
        clients.getExistingClient(place.pairedHostId) === client &&
        client.getState() === 'connected'
      const guarded = source && {
        source,
        failWhenDisconnected: true,
        beforeSend: () => {
          if (!connected() || !current()) {
            throw new LogicalClientCutoverError()
          }
        }
      }
      // Settings end at once on a dropped connection, as the computer screen's menu does, rather
      // than opening whenever it comes back.
      const chatOptions = guarded ?? (settings ? { failWhenDisconnected: true } : undefined)
      void ensureBotHomeChat(scoped, bot.id, chatOptions).then(({ sessionId, unverified }) => {
        if (current()) {
          if ((unverified && (source || place.peer)) || (source && !connected())) {
            Alert.alert(botLinkUnreachableLine(translate, [], getUiIntlLocale()))
            return
          }
          const chatPane = sessionId ? chatPaneKey(sessionId) : null
          openHome(settings ? botSettingsPaneKey(chatPane) : chatPane)
        }
      })
    },
    [clients, openMobileSession, standalone]
  )
}
