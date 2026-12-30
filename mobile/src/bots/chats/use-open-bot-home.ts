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
import type { PhoneBot } from '../core/host-bots-operations'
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

type OpenableBot = HostBot & Partial<Pick<PhoneBot, 'chatSessionId'>>

type OpenBotHomeOptions = {
  source?: BotHomeSource
  homeDraft?: string
  current?: () => boolean
  /** Opens on the listed Home Chat at once. Whether that screen still covers its opener, so its computer
   *  naming a newer Home Chat may move it. */
  corrects?: () => boolean
  onWaiting?: (waiting: boolean) => void
  item?: number
  accessRequestId?: string
  /** Opens on the bot's Items list, as Feed's line for a bot with several asks does. */
  itemsList?: boolean
  /** An existing pane in the bot's home (such as the side chat or thread a row previewed); opens it directly without ensuring Home Chat. */
  paneKey?: string
  /** With `paneKey` or `accessRequestId`: opens only that, so its Back returns here past the bot. */
  itemOnly?: boolean
  /** Its computer is away: opens what the phone stored, on the tab the session page picks itself. */
  offline?: boolean
  /** The bots the computer lists, for an item another of them owns; one it doesn't list isn't there. */
  hostBots?: readonly HostBot[]
}

/** Opens a bot's Home on its paired computer's screen, on its Home Chat whatever tab was last
 *  shown: with `corrects`, at once on the chat the list names, moving only if the host has a newer
 *  one, else once the host started it, which never fails the open. `paneKey` opens an existing
 *  pane in that Home directly (such as a previewed side chat or thread) without ensuring Home Chat.
 *  `homeDraft` lands in Home Chat's composer. `item`: the bot's item with that number opens on its
 *  page instead. `current` false by the time the host answers drops the open. `standalone` opens
 *  it in place of that computer's list, for Home, whose bot lists span computers. */
export function useOpenBotHome({ standalone = false } = {}): (
  place: BotHomePlace,
  bot: OpenableBot,
  options?: OpenBotHomeOptions
) => void {
  const openMobileSession = useOpenMobileSession()
  const clients = useRpcClientContext()
  return useCallback(
    (place: BotHomePlace, bot: OpenableBot, options: OpenBotHomeOptions = {}) => {
      const {
        homeDraft,
        source,
        current,
        corrects,
        item,
        accessRequestId,
        itemsList,
        paneKey,
        itemOnly,
        offline,
        hostBots = []
      } = options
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
      if (
        (accessRequestId || itemsList || paneKey || offline) &&
        item === undefined &&
        !homeDraft
      ) {
        if (current?.() !== false) {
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
        openHome()
        return
      }
      const server = botPlaceClient(client, place)
      const scoped = place.peer ? peerBoundRpcClient(server, place.peer) : server
      if (item !== undefined) {
        const hostKey = hostBotsKey(place.pairedHostId, place.executionHost)
        void readBotItemNumberTarget(scoped, hostKey, item, bot, () => hostBots, translate).then(
          (target) => {
            if (current?.() === false) {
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
      // A link's bot and a peer's are checked before they open, and a draft lands only once.
      const listed = corrects && !source && !place.peer && !homeDraft ? bot.chatSessionId : null
      if (listed) {
        if (current?.() === false) {
          return
        }
        openHome(chatPaneKey(listed))
        void ensureBotHomeChat(scoped, bot.id, { timeoutMs: 30_000 }).then(({ sessionId }) => {
          if (sessionId && sessionId !== listed && corrects?.()) {
            openHome(chatPaneKey(sessionId))
          }
        })
        return
      }
      const connected = () =>
        clients.getExistingClient(place.pairedHostId) === client &&
        client.getState() === 'connected'
      const { onWaiting } = options
      const request = (source || onWaiting) && {
        ...(source ? { source, failWhenDisconnected: true } : { timeoutMs: 30_000 }),
        beforeSend: () => {
          if ((source && !connected()) || current?.() === false) {
            throw new LogicalClientCutoverError()
          }
        }
      }
      onWaiting?.(true)
      void ensureBotHomeChat(scoped, bot.id, request).then(({ sessionId, unverified }) => {
        if (current?.() !== false) {
          onWaiting?.(false)
          if ((unverified && (source || place.peer)) || (source && !connected())) {
            Alert.alert(botLinkUnreachableLine(translate, [], getUiIntlLocale()))
            return
          }
          openHome(sessionId ? chatPaneKey(sessionId) : null)
        }
      })
    },
    [clients, openMobileSession, standalone]
  )
}
