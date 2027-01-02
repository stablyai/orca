// Where the answer to the newest comment will show: until then, the agent's picture and what its chat is
// doing, in the desktop's words. Its room is the answer card's first line, so the picture stays put.
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { Text, View } from 'react-native'
import {
  botItemCommentMailOf,
  botItemCommentWaitText
} from '#shared/bots/items/bot-item-comment-wait'
import type { BotItem, BotItemEvent } from '#shared/bots/items/bot-items'
import {
  SENDING_CUE_DELAY_MS,
  createBotItemCommentWaitHoldHook,
  createBotItemSendingCueHook
} from '#shared/bots/items/bot-item-pending-comment-row'
import { useOptionalHostProtocolGates } from '../../components/host-connection/host-protocol-gates-context'
import { useAppActive, useSharedNow } from '../../hooks/use-now'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useRouteShown } from '../../navigation/route-shown'
import { structuredAgentSessionHostSupport } from '../../session/native-chat/agent-session/mobile-structured-agent-session-host-support'
import { mobileStructuredSessionStatusFeed } from '../../session/native-chat/agent-session/mobile-structured-session-status-feed'
import { MobileNativeChatBreathing } from '../../session/native-chat/transcript/messages/MobileNativeChatBreathing'
import { useThemedStyles } from '../../theme/themed-styles'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { MobileBotAvatarSource } from '../host-bot-row-facts'
import { MobileBotAvatar } from '../avatars/MobileBotAvatar'
import { BOT_ITEM_COMMENT_FACE, botItemCommentCardStyles } from './MobileBotItemCommentCard'
import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'

const useBotItemSendingCue = createBotItemSendingCueHook({ useEffect, useState })
const useBotItemCommentWaitHold = createBotItemCommentWaitHoldHook({ useEffect, useState })
function useCommentWait(
  client: RpcClient | null,
  item: BotItem,
  comment: BotItemEvent,
  sentHere: boolean
): string | null {
  const t = useMobileTranslation()
  const now = useSharedNow(60_000)
  const capabilities = useOptionalHostProtocolGates()?.hostCapabilities
  const statusFeed = useMemo(
    () => structuredAgentSessionHostSupport(capabilities ?? []).statusFeed,
    [capabilities]
  )
  const mail = botItemCommentMailOf(item, comment)
  const feed = client && statusFeed && mail ? mobileStructuredSessionStatusFeed(client) : null
  const subscribe = useCallback(
    (listener: () => void) => (feed ? feed.subscribe(listener) : subscribeToNothing()),
    [feed]
  )
  const read = (): string | null =>
    botItemCommentWaitText(
      mail,
      comment.at,
      mail && feed?.getSnapshot().get(mail.sessionId),
      now,
      t
    )
  const text = useSyncExternalStore(subscribe, read, read)
  // The computer's clock can differ from the phone's.
  const [showAt] = useState(
    () => (sentHere ? Date.now() : Math.min(comment.at, Date.now())) + SENDING_CUE_DELAY_MS
  )
  const shown = useBotItemSendingCue(showAt)
  return useBotItemCommentWaitHold(shown ? text : null)
}

export function MobileBotItemCommentWaitCard({
  client,
  item,
  comment,
  botAvatar,
  held,
  room
}: {
  client: RpcClient | null
  item: BotItem
  comment: BotItemEvent
  botAvatar: MobileBotAvatarSource
  /** The comment was sent in this view: the card's room is there with it, so nothing moves later. */
  held: boolean
  /** Whether its room stays while it says nothing: not above another line, which would leave a hole. */
  room: boolean
}) {
  const styles = useThemedStyles(botItemCommentCardStyles)
  const text = useCommentWait(client, item, comment, held)
  const [shown, setShown] = useState(false)
  if (text !== null && !shown) {
    setShown(true)
  }
  // A page covered by another, or the app in the background, moves nothing.
  const routeShown = useRouteShown()
  const visible = useAppActive() && routeShown
  return text !== null || (room && (held || shown)) ? (
    <View
      style={[styles.card, text === null && styles.empty]}
      accessibilityLiveRegion="polite"
      testID="bot-item-comment-wait"
    >
      <View style={styles.head}>
        <View
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          pointerEvents="none"
        >
          <MobileBotAvatar avatar={botAvatar} size={BOT_ITEM_COMMENT_FACE} circular />
        </View>
        <MobileNativeChatBreathing active={text !== null && visible} style={styles.waitText}>
          <Text style={styles.line}>{text}</Text>
        </MobileNativeChatBreathing>
      </View>
    </View>
  ) : null
}
