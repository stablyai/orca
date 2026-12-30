import AsyncStorage from '@react-native-async-storage/async-storage'
import { Bell, X } from 'lucide-react-native'
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { AccessibilityInfo, Platform, Pressable, Text, View } from 'react-native'
import Svg, { Defs, LinearGradient, Path, Stop } from 'react-native-svg'
import { MotionView } from '../components/motion/css-transition'
import { MOTION_ROLES } from '../components/motion/motion-roles'
import { useMotionState } from '../components/motion/page-motion'
import { EASE_OUT } from '../components/motion/sheet-motion-values'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { feedback, radii, spacing, type } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useMobileColors, useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { useSideRailStrip } from '../layout/side-rail'
import { HOME_RAIL_MIN_HEIGHT, moreTabCenter } from './tabs/MobileHomeTabBar'

// Home wrote this while it had a Feed, so only a phone that knew the old bar has it. Dismissing removes it.
const KNEW_FEED_KEY = 'orca:feedPreviewLayout:v1'
// After the first lists have landed, so it never joins the page's own arrival.
const SHOW_AFTER_MS = 1500

/** Whether to say that Activity moved to More: once, to someone who had it in the bar before. */
export function useActivityMovedNote(inMore: boolean, opened: boolean) {
  const found = useRef(false)
  const [due, setDue] = useState(false)
  const dismiss = useCallback(() => {
    setDue(false)
    void AsyncStorage.removeItem(KNEW_FEED_KEY).catch(() => undefined)
  }, [])
  useEffect(() => {
    let stale = false
    const timer = setTimeout(() => {
      void AsyncStorage.getItem(KNEW_FEED_KEY).then(
        (raw) => {
          if (!stale && raw !== null) {
            if (found.current) {
              dismiss()
            } else {
              setDue(true)
            }
          }
        },
        () => undefined
      )
    }, SHOW_AFTER_MS)
    return () => {
      stale = true
      clearTimeout(timer)
    }
  }, [dismiss])
  // Whoever finds it needs no note.
  useEffect(() => {
    if (opened) {
      found.current = true
    }
    if (due && opened) {
      dismiss()
    }
  }, [due, opened, dismiss])
  return { shown: due && inMore && !opened, dismiss }
}

const EDGE = spacing.md
const RADIUS = 20
const TAIL = { half: 12, height: 13 }

/** The card's outline with its pointer in one stroke, so no seam shows where they meet. */
function calloutPath(width: number, height: number, tailX: number | null): string {
  const r = RADIUS
  const [w, h] = [width - 0.5, height - 0.5]
  const tail =
    tailX === null
      ? ''
      : `H${tailX + TAIL.half}L${tailX + 3} ${h + TAIL.height - 3}Q${tailX} ${h + TAIL.height} ${tailX - 3} ${h + TAIL.height - 3}L${tailX - TAIL.half} ${h}`
  return `M${r} 0.5H${w - r}Q${w} 0.5 ${w} ${r}V${h - r}Q${w} ${h} ${w - r} ${h}${tail}H${r}Q0.5 ${h} 0.5 ${h - r}V${r}Q0.5 0.5 ${r} 0.5Z`
}

/** The raised surface: a faint pink-to-gold wash, with an edge that catches the same light. */
function CalloutSurface(props: { width: number; height: number; tailX: number | null }) {
  const colors = useMobileColors()
  // On the dark surface any more turns it brown.
  const wash = useMobileColorScheme() === 'dark' ? 0.08 : 0.16
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const path = calloutPath(props.width, props.height, props.tailX)
  return (
    <Svg
      width={props.width}
      height={props.height + TAIL.height}
      style={{ position: 'absolute', top: 0, left: 0 }}
      pointerEvents="none"
    >
      <Defs>
        <LinearGradient id={`light-${id}`} x1="0" y1="0" x2="1" y2="1">
          <Stop offset="0" stopColor={colors.calloutPink} stopOpacity={wash} />
          <Stop offset="1" stopColor={colors.calloutGold} stopOpacity={wash * 0.75} />
        </LinearGradient>
        <LinearGradient id={`edge-${id}`} x1="0" y1="0" x2="1" y2="1">
          <Stop offset="0" stopColor={colors.calloutPink} stopOpacity={0.42} />
          <Stop offset="1" stopColor={colors.calloutGold} stopOpacity={0.36} />
        </LinearGradient>
      </Defs>
      <Path d={path} fill={colors.answerCardSurface} />
      <Path d={path} fill={`url(#light-${id})`} stroke={`url(#edge-${id})`} strokeWidth={1} />
    </Svg>
  )
}

/** A callout over the tab bar that points at More: where Activity went, and a way there. */
export function HomeActivityMovedCard(props: {
  tabBarHeight: number
  /** What the page's own bar covers, which the card stands over where the tabs are in the side strip. */
  bottomCovered: number
  onOpen: () => void
  onDismiss: () => void
  /** How far up from the screen's bottom it reaches, for what floats above it. */
  onTopChange: (top: number) => void
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const { onTopChange } = props
  // More is beside the page there, not under it.
  const onRail = (useSideRailStrip()?.height ?? 0) >= HOME_RAIL_MIN_HEIGHT
  const [barWidth, setBarWidth] = useState(0)
  const [size, setSize] = useState({ width: 0, height: 0 })
  const bottom = onRail ? props.bottomCovered + spacing.sm : props.tabBarHeight + TAIL.height - 4
  const tailX = onRail ? null : size.width + EDGE - moreTabCenter(barWidth)
  // Mounts below its place, then rises to it.
  const [arrived, setArrived] = useState(false)
  useEffect(() => setArrived(true), [])
  useEffect(() => onTopChange(bottom + size.height), [onTopChange, bottom, size.height])
  useEffect(() => () => onTopChange(0), [onTopChange])
  const motion = useMotionState(
    { opacity: arrived ? 1 : 0, translateY: arrived ? 0 : MOTION_ROLES.toastIn.fromTranslateY },
    { duration: MOTION_ROLES.toastIn.ms, curve: EASE_OUT }
  )
  const title = t('home.activityMoved.title', 'Activity is now in More')
  const body = t(
    'home.activityMoved.body',
    'Bots and Threads each have their own page, so the combined view moved there.'
  )
  useEffect(() => {
    // Android and pages hear the live region.
    if (Platform.OS === 'ios') {
      AccessibilityInfo.announceForAccessibility(`${title}. ${body}`)
    }
  }, [title, body])
  return (
    <View
      pointerEvents="box-none"
      style={[styles.anchor, { bottom }]}
      onLayout={(event) => setBarWidth(event.nativeEvent.layout.width)}
    >
      <MotionView
        ref={motion.ref}
        accessibilityLiveRegion="polite"
        style={[styles.card, motion.style]}
        onLayout={(event) => {
          const { width, height } = event.nativeEvent.layout
          setSize((was) => (was.width === width && was.height === height ? was : { width, height }))
        }}
      >
        {size.width > 0 ? <CalloutSurface {...size} tailX={tailX} /> : null}
        <View style={styles.tile}>
          <Bell size={20} color={colors.textPrimary} strokeWidth={1.8} />
        </View>
        <View style={styles.words}>
          <Text style={styles.title}>{title}</Text>
          <Text style={styles.body}>{body}</Text>
          <Pressable
            accessibilityRole="button"
            onPress={props.onOpen}
            style={({ pressed }) => [styles.open, pressed && styles.pressed]}
          >
            <Text style={styles.openText}>{t('home.activityMoved.open', 'Open Activity')}</Text>
          </Pressable>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('chat.sendError.dismiss', 'Dismiss')}
          onPress={props.onDismiss}
          style={({ pressed }) => [styles.dismiss, pressed && styles.pressed]}
        >
          <X size={16} color={colors.textSecondary} strokeWidth={2.2} />
        </Pressable>
      </MotionView>
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors, scheme) => ({
  anchor: {
    position: 'absolute',
    left: 0,
    right: 0,
    paddingHorizontal: EDGE,
    alignItems: 'flex-end'
  },
  card: {
    // Wide enough to stand over a phone's whole search bar rather than half of it.
    width: '100%',
    maxWidth: 420,
    flexDirection: 'row',
    gap: spacing.md,
    padding: spacing.lg,
    borderRadius: RADIUS,
    backgroundColor: colors.answerCardSurface,
    boxShadow:
      scheme === 'dark'
        ? `0px 0px 28px ${colors.calloutPink}14, 0px -4px 32px rgba(0, 0, 0, 0.5)`
        : `0px 0px 24px ${colors.calloutPink}26, 0px 2px 28px rgba(0, 0, 0, 0.12)`
  },
  tile: {
    width: 38,
    height: 38,
    borderRadius: radii.tile,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: `${colors.calloutPink}${scheme === 'dark' ? '1f' : '2e'}`
  },
  words: { flex: 1, minWidth: 0 },
  // Clears the close button beside it.
  title: {
    ...type.rowTitle,
    fontWeight: '600',
    color: colors.textPrimary,
    paddingRight: spacing.lg
  },
  body: { ...type.rowSubtitle, marginTop: spacing.xxs, color: colors.answerCardTextSecondary },
  open: {
    alignSelf: 'flex-start',
    minHeight: 36,
    marginTop: spacing.md,
    paddingHorizontal: spacing.lg,
    justifyContent: 'center',
    borderRadius: radii.pill,
    backgroundColor: colors.textPrimary
  },
  openText: { ...type.buttonCompact, color: colors.bgBase },
  dismiss: {
    position: 'absolute',
    top: 0,
    right: 0,
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center'
  },
  pressed: { opacity: feedback.pressedOpacity }
}))
