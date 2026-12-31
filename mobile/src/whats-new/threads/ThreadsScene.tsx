import { Ellipsis } from 'lucide-react-native'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { StyleSheet, Text, View } from 'react-native'
import { Gesture, GestureDetector } from 'react-native-gesture-handler'
import Animated, {
  Easing,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming
} from 'react-native-reanimated'
import { threadSwipeActions } from '../../agents/threads/thread-row-actions'
import { transientToastStylesSheet } from '../../components/feedback/transient-toast-styles'
import { glassSurface } from '../../components/glass/glass-surface'
import { ListGroup } from '../../components/list/ListGroup'
import {
  actionsWidth,
  SwipeActionButton,
  useSwipedCard
} from '../../components/list/SwipeActionButton'
import { SETTLE_SPRING } from '../../components/motion/sheet-motion-values'
import { NAV_BAR_HEIGHT } from '../../components/nav-bar/NavBar'
import { NAV_BAR_BUTTON_SIZE, NAV_BAR_ICON_SIZE } from '../../components/nav-bar/NavBarButton'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { triggerMediumImpact } from '../../platform/haptics/haptics'
import { radii, spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import type { AnnouncementSceneProps } from '../announcement'
import { LiftedPiece } from '../scene/LiftedPiece'
import { SceneFinger } from '../scene/SceneFinger'
import { ScenePhone } from '../scene/ScenePhone'
import { useEased } from '../scene/use-eased'
import { useSceneSteps } from '../scene/use-scene-steps'
import { sampleThreads, type SampleThread, type SampleThreads } from './sample-threads'
import { SampleThreadRow } from './SampleThreadRow'
import { useSnoozeSample } from './use-snooze-sample'

const ROW_WIDTH = 368
const ROW_HEIGHT = 63
const ACTIONS = actionsWidth(2)
const COMMIT = 210
const FILL_MS = 200

/** The Threads tab on a phone, then one row swiped away, then its snooze times. */
export function ThreadsScene({ page, moving, onTouched }: AnnouncementSceneProps) {
  const colors = useMobileColors()
  const [sample] = useState(() => sampleThreads(Date.now()))
  const snooze = useSnoozeSample(sample.now)
  const [toast, setToast] = useState<string | null>(null)
  const [snoozing, setSnoozing] = useState(true)
  const [picked, setPicked] = useState(false)
  const [lastPage, setLastPage] = useState(page)
  if (page !== lastPage) {
    setLastPage(page)
    setToast(null)
    setSnoozing(true)
    setPicked(false)
  }
  useSceneSteps(`snooze-${page}`, page === 2 && moving, [
    [1900, () => setPicked(true)],
    [2400, () => setSnoozing(false)],
    [2600, () => setToast(snooze.confirmation)]
  ])
  return (
    <>
      <ScenePhone top={62} scale={0.76} dimmed={page > 0} moving={moving}>
        <ThreadsScreen sample={sample} moving={moving} liftedOut={page === 1} />
      </ScenePhone>
      <LiftedPiece
        shown={page === 1 && toast === null}
        top={290}
        width={ROW_WIDTH}
        radius={18}
        background={colors.groupedPage}
        moving={moving}
      >
        {page === 1 ? (
          <SwipeToFinish
            thread={sample.finished}
            moving={moving}
            onTouched={onTouched}
            onToast={setToast}
          />
        ) : null}
      </LiftedPiece>
      <LiftedPiece
        shown={page === 2 && (snoozing || !moving)}
        top={104}
        width={330}
        radius={radii.sheet}
        background={colors.sheetSurface}
        moving={moving}
      >
        <SnoozeTimes title={sample.finished.row.title} choices={snooze.choices} picked={picked} />
      </LiftedPiece>
      <SceneToast message={page === 2 && !moving ? null : toast} />
    </>
  )
}

function ThreadsScreen(props: { sample: SampleThreads; moving: boolean; liftedOut: boolean }) {
  const { sample, moving, liftedOut } = props
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  return (
    <View style={styles.screen}>
      <View style={styles.header}>
        <Text style={styles.title}>{t('home.tabs.sessions', 'Threads')}</Text>
        <View style={styles.more}>
          <Ellipsis size={NAV_BAR_ICON_SIZE} color={colors.textPrimary} />
        </View>
      </View>
      {sample.threads.map((thread, index) => (
        <Arriving key={thread.row.key} order={index} moving={moving}>
          <View style={liftedOut && thread === sample.finished && styles.gone}>
            <SampleThreadRow thread={thread} />
          </View>
        </Arriving>
      ))}
    </View>
  )
}

/** Rises into place once, a beat after the one above it. */
function Arriving(props: { order: number; moving: boolean; children: ReactNode }) {
  const at = useEased(1, { moving: props.moving, ms: 700, delay: 420 + props.order * 55, from: 0 })
  const style = useAnimatedStyle(
    () => ({ opacity: at.get(), transform: [{ translateY: (1 - at.get()) * 26 }] }),
    [at]
  )
  return <Animated.View style={style}>{props.children}</Animated.View>
}

function SwipeToFinish(props: {
  thread: SampleThread
  moving: boolean
  onTouched: () => void
  onToast: (message: string | null) => void
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const { moving, onTouched, onToast } = props
  const x = useSharedValue(moving ? 0 : -ACTIONS)
  const start = useSharedValue(0)
  // 0 to 1 as Done takes the whole swipe.
  const filled = useSharedValue(0)
  const height = useSharedValue(ROW_HEIGHT)
  const [demo, setDemo] = useState(moving)
  const [round, setRound] = useState(0)
  const [finger, setFinger] = useState<{ x: number; y: number; down?: boolean } | null>(null)

  const finish = () => {
    triggerMediumImpact()
    onToast(t('agents.threads.markedDone', 'Marked as done'))
    x.set(withTiming(-ROW_WIDTH, { duration: 200 }))
    height.set(withTiming(0, { duration: 320, easing: Easing.bezier(0.22, 1, 0.36, 1) }))
    setRound((count) => count + 1)
  }
  // The row comes back, so it can be tried again.
  useEffect(() => {
    if (round === 0) {
      return
    }
    const timer = setTimeout(() => {
      onToast(null)
      x.set(0)
      filled.set(0)
      height.set(withTiming(ROW_HEIGHT, { duration: 320 }))
    }, 2600)
    return () => clearTimeout(timer)
  }, [round, onToast, x, filled, height])

  // Reduce Motion turned on midway: rest where it would have stood.
  useEffect(() => {
    if (!moving) {
      x.set(-ACTIONS)
    }
  }, [moving, x])
  const slide = (to: number, duration: number) =>
    x.set(withTiming(to, { duration, easing: Easing.bezier(0.22, 1, 0.36, 1) }))
  useSceneSteps('swipe', demo && moving, [
    [1000, () => setFinger({ x: 290, y: 30 })],
    [1400, () => setFinger({ x: 290, y: 30, down: true })],
    [1600, () => (slide(-ACTIONS, 560), setFinger({ x: 160, y: 30, down: true }))],
    [3100, () => (slide(-COMMIT - 60, 380), setFinger({ x: 30, y: 30, down: true }))],
    [3300, () => filled.set(withTiming(1, { duration: FILL_MS }))],
    [3560, () => (setFinger(null), finish())]
  ])

  const drag = useMemo(
    () => {
      const touch = () => {
        setDemo(false)
        onTouched()
      }
      return Gesture.Pan()
        .activeOffsetX([-10, 10])
        .failOffsetY([-12, 12])
        .onStart(() => {
          start.set(x.get())
          runOnJS(touch)()
        })
        .onUpdate((event) => {
          const next = Math.min(0, start.get() + event.translationX)
          if (next < -COMMIT !== x.get() < -COMMIT) {
            filled.set(withTiming(next < -COMMIT ? 1 : 0, { duration: FILL_MS }))
          }
          x.set(next)
        })
        .onEnd((event) => {
          if (x.get() < -COMMIT) {
            runOnJS(finish)()
            return
          }
          const open = x.get() + event.velocityX * 0.12 < -ACTIONS / 2
          x.set(withSpring(open ? -ACTIONS : 0, SETTLE_SPRING))
        })
    },
    // `finish` only touches shared values and setters.
    [onTouched, start, x, filled]
  )
  const boxStyle = useAnimatedStyle(() => ({ height: height.get() }), [height])
  const card = useSwipedCard(x)
  const pressed = (then: () => void) => () => {
    setDemo(false)
    onTouched()
    then()
  }
  const back = pressed(() => slide(0, 300))
  const handlers = {
    onDone: pressed(finish),
    onSnooze: back,
    onReopen: back,
    onWake: back,
    onDelete: back
  }
  const actions = threadSwipeActions(props.thread.row, handlers, colors, t)
  return (
    <>
      <GestureDetector gesture={drag}>
        <Animated.View style={[styles.swipe, boxStyle]}>
          {actions.map((action, index) => (
            <SwipeActionButton
              key={action.id}
              action={action}
              offset={x}
              filled={filled}
              side="trailing"
              edge="right"
              place={actions.length - 1 - index}
              count={actions.length}
              onPress={action.onPress}
            />
          ))}
          <Animated.View style={[styles.swipeRow, card.rowStyle]}>
            <SampleThreadRow thread={props.thread} />
            <Animated.View pointerEvents="none" style={card.cardStyle} />
          </Animated.View>
        </Animated.View>
      </GestureDetector>
      <SceneFinger at={demo && moving ? finger : null} />
    </>
  )
}

function SnoozeTimes(props: {
  title: string
  choices: ReturnType<typeof useSnoozeSample>['choices']
  picked: boolean
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  return (
    <View style={styles.snoozeSheet}>
      <View style={styles.snoozeHeader}>
        <Text style={styles.snoozeTitle}>{t('agents.threads.snooze', 'Snooze')}</Text>
        <Text style={styles.snoozeSubtitle} numberOfLines={1}>
          {props.title}
        </Text>
      </View>
      <ListGroup>
        {props.choices.map(({ id, label, until }) => (
          <View
            key={id}
            style={[styles.snoozeRow, props.picked && id === 'tomorrow' && styles.snoozePicked]}
          >
            <Text style={styles.snoozeLabel}>{label}</Text>
            <Text style={styles.snoozeUntil}>{until}</Text>
          </View>
        ))}
      </ListGroup>
    </View>
  )
}

function SceneToast({ message }: { message: string | null }) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const toastStyles = useThemedStyles(transientToastStylesSheet)
  const [last, setLast] = useState(message)
  if (message !== null && message !== last) {
    setLast(message)
  }
  const at = useEased(message ? 1 : 0, { moving: true, ms: 340, from: 0 })
  const style = useAnimatedStyle(
    () => ({ opacity: at.get(), transform: [{ translateY: (1 - at.get()) * 14 }] }),
    [at]
  )
  return (
    <Animated.View style={[styles.toastBox, style]} pointerEvents="none">
      <View style={[toastStyles.pill, toastStyles.withAction]}>
        <Text style={toastStyles.message}>{last ?? ''}</Text>
        <Text style={toastStyles.action}>{t('agents.threads.undo', 'Undo')}</Text>
      </View>
    </Animated.View>
  )
}

const stylesSheet = themedStyleSheet((colors, scheme) => ({
  screen: { flex: 1, paddingTop: 50 },
  header: {
    height: NAV_BAR_HEIGHT,
    marginBottom: spacing.xsm,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.lg
  },
  title: { ...type.homeTabTitle, color: colors.textPrimary },
  more: {
    ...glassSurface('bar', scheme, {
      backgroundColor: colors.sheetGroup,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.composerBorder
    }),
    width: NAV_BAR_BUTTON_SIZE,
    height: NAV_BAR_BUTTON_SIZE,
    borderRadius: radii.button,
    alignItems: 'center',
    justifyContent: 'center'
  },
  gone: { opacity: 0 },
  swipe: { overflow: 'hidden' },
  swipeRow: { height: ROW_HEIGHT, backgroundColor: colors.groupedPage },
  snoozeSheet: { padding: 14, paddingTop: 0 },
  snoozeHeader: { alignItems: 'center', paddingVertical: 14 },
  snoozeTitle: { ...type.navTitle, color: colors.textPrimary },
  snoozeSubtitle: { ...type.navSubtitle, color: colors.textSecondary },
  snoozeRow: {
    height: 52,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.lg
  },
  snoozePicked: { backgroundColor: colors.translucentFill },
  snoozeLabel: { ...type.rowTitle, color: colors.textPrimary },
  snoozeUntil: { ...type.rowValue, color: colors.textMuted },
  toastBox: { position: 'absolute', left: 0, right: 0, bottom: 26, alignItems: 'center' }
}))
