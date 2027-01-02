import { useLayoutEffect, useRef, useState, type ReactNode, type Ref } from 'react'
import { Pressable, Text, View, useWindowDimensions, type HostInstance } from 'react-native'
import Animated from 'react-native-reanimated'
import { MobileBotAvatar } from '../bots/avatars/MobileBotAvatar'
import type { MobileBotAvatarSource } from '../bots/host-bot-row-facts'
import { TailClippedText } from '../components/list/TailClippedText'
import { StatusDot } from '../components/feedback/StatusDot'
import type { ConnectionState } from '../transport/connection/connection-state'
import type { ConnectionVerdict } from '../transport/connection/connection-health'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { pressedStyle, type } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useSystemTextScale } from '../theme/use-system-text-scale'
import { MobileForkMarkedName } from './fork/MobileForkMarkedName'
import { MobileSessionTabMark } from './tabs/MobileSessionTabMark'
import {
  isForkedChatTab,
  isPathTitle,
  type MobileSessionTabSummary
} from './tabs/mobile-session-tab-rows'
import { useNavRail } from '../layout/nav-rail'
import type { MobileSessionTabSwipe } from './tabs/use-mobile-session-tab-swipe'

/** Keep this header choice off the shared row. Its botAvatar also protects Home from closing. */
export function sessionTitleTabMark(
  row: MobileSessionTabSummary,
  botAvatar?: MobileBotAvatarSource
) {
  return botAvatar && row.tab.type === 'agent-session' ? (
    <MobileBotAvatar avatar={botAvatar} size={16} />
  ) : (
    <MobileSessionTabMark row={row} size={16} />
  )
}

/** The top bar's title: the open tab with its mark, and the workspace (or what's wrong with the connection) under it. */
export function MobileSessionTitleBlock({
  ref,
  title,
  forked = false,
  leading,
  swipeBotAvatar,
  subtitle,
  hostChip,
  endsInState = false,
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
  swipeBotAvatar?: MobileBotAvatarSource
  subtitle: string
  /** Where the open tab runs, before the subtitle; set only while the desktop's Fleet is on. */
  hostChip?: ReactNode
  /** The line ends in "· Offline", which stays when the name is cut, alone if need be, and is read out. */
  endsInState?: boolean
  /** The connection's dot, shown only while something is wrong with it. */
  status: { state: ConnectionState; verdict?: ConnectionVerdict } | null
  accessibilityLabel: string
  /** Opens the open tab's actions; absent with no tab open. */
  onPress?: () => void
  showConnectionRetry: boolean
  onRetry: () => void
  swipe?: MobileSessionTabSwipe
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const inRail = useNavRail()
  const { width } = useWindowDimensions()
  const fontScale = useSystemTextScale()
  const line = [width, fontScale, subtitle].join()
  const [reasonFirstLine, setReasonFirstLine] = useState('')
  // The line ends in "· Retry", which stays when larger text cuts the reason, unless that leaves too little of it.
  const retryAt =
    (showConnectionRetry || endsInState) && reasonFirstLine !== line
      ? subtitle.lastIndexOf(' · ')
      : -1
  const whole = endsInState && reasonFirstLine === line ? subtitle.split(' · ').at(-1) : subtitle
  const reason = useRef<HostInstance>(null)
  useLayoutEffect(() => {
    const room = retryAt < 0 ? 0 : (reason.current?.getBoundingClientRect().width ?? 0)
    // A short name needs little room: its letters are at least about a quarter as wide as they are high.
    const least = Math.min(3, retryAt / 4) * type.navSubtitle.fontSize * fontScale
    // Zero on a covered page; one in view keeps its minWidth.
    if (room > 0 && room < least) {
      setReasonFirstLine(line)
    }
  })
  const subtitleRow = (
    <>
      {status ? <StatusDot state={status.state} verdict={status.verdict} /> : null}
      {hostChip}
      {/* An outage is said here only, so here it is read out. */}
      <Text
        ref={reason}
        style={[styles.subtitle, retryAt >= 0 && styles.reason]}
        numberOfLines={1}
        accessibilityLiveRegion={status ? 'polite' : 'none'}
      >
        {retryAt < 0 ? whole : subtitle.slice(0, retryAt)}
      </Text>
      {retryAt < 0 ? null : (
        <Text style={[styles.subtitle, styles.retry]} numberOfLines={1}>
          {`\u00a0${subtitle.slice(retryAt + 1)}`}
        </Text>
      )}
    </>
  )
  const side = (row: MobileSessionTabSummary | undefined) =>
    row && {
      title: row.title,
      forked: isForkedChatTab(row.tab),
      leading: sessionTitleTabMark(row, swipeBotAvatar)
    }
  const layers = [side(swipe?.previous), { title, forked, leading }, side(swipe?.next)]
  // A button's label replaces the text in it, so whichever holds the outage names it too.
  // Reconnect is a sibling of the title action: screen readers drop a control nested in another.
  return (
    <View ref={ref} style={[styles.block, inRail && styles.atStart]}>
      <Pressable
        style={({ pressed }) => [
          styles.titleAction,
          inRail && styles.atStart,
          !showConnectionRetry && styles.titleActionFull,
          pressed && onPress && !swipe?.dragging && pressedStyle
        ]}
        onPress={onPress}
        disabled={!onPress}
        accessibilityRole={onPress ? 'button' : 'header'}
        accessibilityLabel={
          (status || endsInState) && !showConnectionRetry
            ? `${accessibilityLabel}, ${subtitle}`
            : accessibilityLabel
        }
        accessibilityHint={
          onPress ? t('session.tabBar.actionsHint', 'Shows actions for this tab') : undefined
        }
      >
        <View
          style={[swipe ? styles.track : styles.fit, inRail && styles.atStart]}
          onLayout={swipe?.onTrackLayout}
        >
          {layers.map((layer, slot) =>
            layer ? (
              <Animated.View
                key={slot}
                style={[styles.titleRow, slot !== 1 && styles.sideLayer, swipe?.layerStyles[slot]]}
                importantForAccessibility={slot === 1 ? 'auto' : 'no-hide-descendants'}
                accessibilityElementsHidden={slot !== 1}
              >
                {layer.leading ? <View style={styles.leading}>{layer.leading}</View> : null}
                {layer.forked ? (
                  <Text style={styles.title} numberOfLines={1}>
                    <MobileForkMarkedName name={layer.title} />
                  </Text>
                ) : isPathTitle(layer.title) ? (
                  <View style={styles.pathTitle}>
                    <TailClippedText style={styles.title}>{layer.title}</TailClippedText>
                  </View>
                ) : (
                  <Text style={styles.title} numberOfLines={1}>
                    {layer.title}
                  </Text>
                )}
              </Animated.View>
            ) : null
          )}
        </View>
        {showConnectionRetry ? null : <View style={styles.subtitleRow}>{subtitleRow}</View>}
      </Pressable>
      {showConnectionRetry ? (
        <Pressable
          style={({ pressed }) => [styles.subtitleRow, styles.retryRow, pressed && pressedStyle]}
          onPress={onRetry}
          accessibilityRole="button"
          accessibilityLabel={`${t('common.offline.reconnect', 'Reconnect')}, ${subtitle}`}
        >
          {subtitleRow}
        </Pressable>
      ) : null}
    </View>
  )
}

// NavBar's title and subtitle, so the session bar reads like every other screen's.
const stylesSheet = themedStyleSheet((colors) => ({
  block: { maxWidth: '100%', minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  titleAction: { maxWidth: '100%', alignItems: 'center' },
  // Without a reconnect row the title action keeps the whole 44 pt bar.
  titleActionFull: { minHeight: 44, justifyContent: 'center' },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 6, maxWidth: '100%' },
  // Asks for all the room NavBar's centre allows, as a long title does, so a neighbour's title has it too.
  track: { width: 9999, maxWidth: '100%', alignItems: 'center', overflow: 'hidden' },
  atStart: { alignItems: 'flex-start' },
  fit: { maxWidth: '100%' },
  sideLayer: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    justifyContent: 'center'
  },
  // Keeps web SVGs from shrinking before the title ellipsizes.
  leading: { flexShrink: 0 },
  title: {
    ...type.navTitle,
    flexShrink: 1,
    minWidth: 0,
    color: colors.textPrimary
  },
  pathTitle: { flexShrink: 1, minWidth: 0 },
  // Keeps its line while blank, so the title never moves when the place arrives.
  subtitleRow: {
    minHeight: type.navSubtitle.lineHeight,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    minWidth: 0,
    maxWidth: '100%'
  },
  // A finger's height around the one line, without moving it.
  retryRow: { paddingTop: 6, marginTop: -6, paddingBottom: 14, marginBottom: -14 },
  subtitle: { ...type.navSubtitle, flexShrink: 1, color: colors.textSecondary },
  reason: { minWidth: 1 },
  // Takes back the row's gap: it reads on from the reason.
  retry: { flexShrink: 0, marginLeft: -5 }
}))
