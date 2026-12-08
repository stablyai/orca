import type { ReactNode, Ref } from 'react'
import type { HostInstance } from 'react-native'
import Animated from 'react-native-reanimated'
import { TailClippedText } from '../components/list/TailClippedText'
import { StatusDot } from '../components/feedback/StatusDot'
import type { ConnectionState } from '../transport/connection/connection-state'
import type { ConnectionVerdict } from '../transport/connection/connection-health'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { Text } from '../ui/components/Text'
import { cn, Pressable, View } from '../ui/primitives'
import { fontWeights, textStyles } from '../ui/theme/tokens'
import { useUiColors } from '../ui/theme/use-ui-colors'
import { MobileForkMarkedName } from './fork/MobileForkMarkedName'
import { MobileSessionTabMark } from './tabs/MobileSessionTabMark'
import {
  isForkedChatTab,
  isPathTitle,
  type MobileSessionTabSummary
} from './tabs/mobile-session-tab-rows'
import type { MobileSessionTabSwipe } from './tabs/use-mobile-session-tab-swipe'

/** The top bar's title: the open tab with its mark, and the workspace (or what's wrong with the connection) under it. */
export function MobileSessionTitleBlock({
  ref,
  title,
  forked = false,
  leading,
  subtitle,
  status,
  accessibilityLabel,
  onPress,
  showConnectionRetry,
  onRetry,
  swipe
}: {
  ref?: Ref<HostInstance>
  title: string
  /** The title names a forked chat, drawn after the fork mark. */
  forked?: boolean
  /** Before the title: the tab's mark, or a bot's avatar. */
  leading?: ReactNode
  subtitle: string
  /** The connection's dot, shown only while something is wrong with it. */
  status: { state: ConnectionState; verdict?: ConnectionVerdict } | null
  accessibilityLabel: string
  /** Opens the open tab's actions; absent with no tab open. */
  onPress?: () => void
  showConnectionRetry: boolean
  onRetry: () => void
  swipe?: MobileSessionTabSwipe
}): React.JSX.Element {
  const t = useMobileTranslation()
  const colors = useUiColors()
  // TailClippedText takes a style: Paper's headline in foreground.
  const pathTitle = {
    ...textStyles.body,
    fontWeight: fontWeights.semibold.native,
    color: colors.foreground,
    flexShrink: 1,
    minWidth: 0
  }
  const subtitleRow = (
    <>
      {status ? <StatusDot state={status.state} verdict={status.verdict} /> : null}
      <Text variant="caption" tone="muted" numberOfLines={1} className="shrink">
        {subtitle}
      </Text>
    </>
  )
  const side = (row: MobileSessionTabSummary | undefined) =>
    row && {
      title: row.title,
      forked: isForkedChatTab(row.tab),
      leading: <MobileSessionTabMark row={row} size={16} />
    }
  const layers = [side(swipe?.previous), { title, forked, leading }, side(swipe?.next)]
  // Reconnect is a sibling of the title action: screen readers drop a control nested in another.
  return (
    <View ref={ref} className="min-h-11 max-w-full items-center justify-center">
      <Pressable
        className={cn(
          'max-w-full items-center',
          // Without a reconnect row the title action keeps the whole 44 pt bar.
          !showConnectionRetry && 'min-h-11 justify-center',
          onPress && !swipe?.dragging && 'active:opacity-85'
        )}
        onPress={onPress}
        disabled={!onPress}
        accessibilityRole={onPress ? 'button' : 'header'}
        accessibilityLabel={accessibilityLabel}
        accessibilityHint={
          onPress ? t('session.tabBar.actionsHint', 'Shows actions for this tab') : undefined
        }
      >
        <View
          // Asks for all the room the bar's centre allows, so a neighbour's title has it too.
          className={swipe ? 'w-[9999px] max-w-full items-center overflow-hidden' : 'max-w-full'}
          onLayout={swipe?.onTrackLayout}
        >
          {layers.map((layer, slot) =>
            layer ? (
              <Animated.View
                key={slot}
                style={[TITLE_ROW, slot !== 1 && SIDE_LAYER, swipe?.layerStyles[slot]]}
                importantForAccessibility={slot === 1 ? 'auto' : 'no-hide-descendants'}
                accessibilityElementsHidden={slot !== 1}
              >
                {/* Keeps web SVGs from shrinking before the title ellipsizes. */}
                {layer.leading ? <View className="shrink-0">{layer.leading}</View> : null}
                {layer.forked ? (
                  <Text variant="headline" numberOfLines={1} className="min-w-0 shrink">
                    <MobileForkMarkedName name={layer.title} />
                  </Text>
                ) : isPathTitle(layer.title) ? (
                  <View className="min-w-0 shrink">
                    <TailClippedText style={pathTitle}>{layer.title}</TailClippedText>
                  </View>
                ) : (
                  <Text variant="headline" numberOfLines={1} className="min-w-0 shrink">
                    {layer.title}
                  </Text>
                )}
              </Animated.View>
            ) : null
          )}
        </View>
        {showConnectionRetry ? null : <View className={SUBTITLE_ROW_CLASS}>{subtitleRow}</View>}
      </Pressable>
      {showConnectionRetry ? (
        <Pressable
          className={cn(SUBTITLE_ROW_CLASS, 'active:opacity-85')}
          onPress={onRetry}
          accessibilityRole="button"
          accessibilityLabel={t('session.header.reconnectToDesktop', 'Reconnect to desktop')}
        >
          {subtitleRow}
        </Pressable>
      ) : null}
    </View>
  )
}

const SUBTITLE_ROW_CLASS = 'min-w-0 max-w-full flex-row items-center gap-1'

// Reanimated takes no className: the title row's layout, and a neighbour's layer stacked over it.
const TITLE_ROW = { flexDirection: 'row', alignItems: 'center', gap: 8, maxWidth: '100%' } as const
const SIDE_LAYER = {
  position: 'absolute',
  top: 0,
  right: 0,
  bottom: 0,
  left: 0,
  justifyContent: 'center'
} as const
