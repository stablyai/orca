// The line at the end of an item's Activity on the phone: what goes on now (botItemNow, in the desktop's
// words), or what a Waiting item waits on, where the desktop has its card.
import { useCallback, useMemo, useSyncExternalStore, type ReactNode } from 'react'
import { Text, View } from 'react-native'
import {
  botItemNow,
  botItemOpenPrRows,
  isBotItemChatQuiet,
  type BotItemNow
} from '#shared/bots/items/bot-item-now'
import type { BotItem } from '#shared/bots/items/bot-items'
import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'
import { AgentStateDot } from '../../agents/presentation/AgentStateDot'
import { AgentWorkingSpinner } from '../../agents/presentation/AgentWorkingSpinner'
import { useOptionalHostProtocolGates } from '../../components/host-connection/host-protocol-gates-context'
import { useSharedNow } from '../../hooks/use-now'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { structuredAgentSessionHostSupport } from '../../session/native-chat/agent-session/mobile-structured-agent-session-host-support'
import { mobileStructuredSessionStatusFeed } from '../../session/native-chat/agent-session/mobile-structured-session-status-feed'
import { useMobileMessageTime } from '../../session/native-chat/transcript/messages/use-mobile-message-time'
import { useThemedStyles } from '../../theme/themed-styles'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { styles as stylesSheet } from './mobile-bot-item-activity-styles'
import { MobileBotItemStatusIcon } from './MobileBotItemStatusIcon'

const ICON = 10

/** `client`: null while the host can't be asked, so nothing is known. `commentDue`: a comment is on its
 *  way to the chat. */
export function useMobileBotItemNow(
  client: RpcClient | null,
  item: BotItem,
  commentDue: boolean
): BotItemNow | null {
  const t = useMobileTranslation()
  const now = useSharedNow(60_000)
  const capabilities = useOptionalHostProtocolGates()?.hostCapabilities
  const statusFeed = useMemo(
    () => structuredAgentSessionHostSupport(capabilities ?? []).statusFeed,
    [capabilities]
  )
  const feed = client && statusFeed ? mobileStructuredSessionStatusFeed(client) : null
  const subscribe = useCallback(
    (listener: () => void) => (feed ? feed.subscribe(listener) : subscribeToNothing()),
    [feed]
  )
  const read = (): boolean =>
    !item.chat.gone && isBotItemChatQuiet(feed?.getSnapshot().get(item.chat.id), now)
  const chatQuiet = useSyncExternalStore(subscribe, read, read)
  return client
    ? botItemNow(item, botItemOpenPrRows(item.links), chatQuiet && !commentDue, now, t)
    : null
}

function LastLine({
  icon,
  children,
  at
}: {
  icon: ReactNode
  children: ReactNode
  at?: number
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const time = useMobileMessageTime()
  return (
    <View style={styles.event} testID="bot-item-now">
      <View style={styles.eventIcon}>{icon}</View>
      <View style={styles.eventBody}>
        <Text style={styles.line}>{children}</Text>
      </View>
      {at === undefined ? null : (
        <Text style={styles.meta} accessibilityLabel={time.full(at)}>
          {time.label(at)}
        </Text>
      )}
    </View>
  )
}

export function MobileBotItemNowLine({ line }: { line: BotItemNow }): React.JSX.Element {
  return (
    <LastLine
      icon={
        line.live ? <AgentWorkingSpinner size={ICON} /> : <AgentStateDot state="idle" decorative />
      }
    >
      {line.text}
    </LastLine>
  )
}

export function MobileBotItemWaitLine({
  wait
}: {
  wait: NonNullable<BotItem['wait']>
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  return (
    <LastLine icon={<MobileBotItemStatusIcon status="waiting" />} at={wait.at}>
      <Text style={styles.actor}>{t('bots.items.activity.waitingOn', 'Waiting on')}</Text>
      {`\n${wait.text}`}
    </LastLine>
  )
}
