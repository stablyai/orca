import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { StyleSheet, View } from 'react-native'
import Animated, {
  Easing,
  ReduceMotion,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
  type SharedValue
} from 'react-native-reanimated'
import {
  PUSH_CURVE,
  PUSH_SLIDE_MS,
  PUSH_UNDER_DIM,
  PUSH_UNDER_SHIFT
} from '../../navigation/push-motion'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { RouteShownContext, useRouteShown } from '../../navigation/route-shown'
import { REDUCED_MOTION_FADE_MS } from '../motion/sheet-motion-values'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { KeyedBottomDrawer } from './keyed-bottom-drawer'
import type { MountedBottomDrawerProps } from './mounted-bottom-drawer'

type Props = {
  visible: boolean
  onClose: () => void
  onDismissChange?: (dismissing: boolean) => void
  onAfterClose?: () => void
  children: ReactNode
  /** False while a commit is in flight: no swipe, backdrop tap or Back closes it. */
  dismissible?: boolean
  dragContentToDismiss?: boolean
  contentScrollable?: boolean
  // Stable outer frame keeps docked input above keyboard while results reflow; content-sized sheets move it on every list change.
  fillAvailable?: boolean
  // Pin outer sheet under fill picker without extra touches, backdrop or keyboard lift.
  interactive?: boolean
  zIndex?: number
  scrollResetKey?: string | null
  edgeToEdge?: boolean
  /** Docked full-width below the sheet (within horizontal safe areas); it pads the bottom safe area itself. */
  footer?: ReactNode
  position?: MountedBottomDrawerProps['position']
}

const SHOWN = 'shown'
const sheetKey = () => SHOWN

export function BottomDrawer({ visible, onClose, onAfterClose, children, ...drawerProps }: Props) {
  // A closing sheet leaves as it was: its parent has often cleared what the children draw.
  const shown = useRef(children)
  useLayoutEffect(() => {
    if (visible) {
      shown.current = children
    }
  })
  // Closed drawers render nothing to avoid Reanimated/Gesture setup in hot paths even when parent mounts them.
  return (
    <KeyedBottomDrawer
      {...drawerProps}
      sheet={visible ? SHOWN : null}
      sheetKey={sheetKey}
      onClose={onClose}
      onAfterClose={onAfterClose}
    >
      {/* react-doctor-disable-next-line react-doctor/no-ref-current-in-render */}
      {() => (visible ? children : shown.current)}
    </KeyedBottomDrawer>
  )
}

// The push between a drawer's (or a screen's) pages lives beside BottomDrawer: as its own module it costs the page bundle a shared chunk under the asset ceiling.
// Built per call: a module-level easing would run before a test's Reanimated mock can serve it.
function pageTiming(reducedMotion: boolean) {
  // Under Reduce Motion the page cross-fades instead of sliding, and that fade must still run.
  return reducedMotion
    ? { duration: REDUCED_MOTION_FADE_MS, reduceMotion: ReduceMotion.Never }
    : { duration: PUSH_SLIDE_MS, easing: Easing.bezier(...PUSH_CURVE) }
}

export function useOptionPager<Key extends string>() {
  const reducedMotion = useReduceMotion()
  const [page, setPage] = useState<Key | null>(null)
  // 0 shows the page; 1 parks it one width to the right.
  const slide = useSharedValue(1)

  const open = useCallback(
    (key: Key) => {
      slide.value = 1
      setPage(key)
      slide.value = withTiming(0, pageTiming(reducedMotion))
    },
    [reducedMotion, slide]
  )
  const close = useCallback(() => {
    slide.value = withTiming(1, pageTiming(reducedMotion), (finished) => {
      if (finished) {
        runOnJS(setPage)(null)
      }
    })
  }, [reducedMotion, slide])

  /** Close, then run `after` once the page is gone, e.g. to clear what it showed. */
  const closeThen = useCallback(
    (after: () => void) => {
      slide.value = withTiming(1, pageTiming(reducedMotion), (finished) => {
        if (finished) {
          runOnJS(setPage)(null)
          runOnJS(after)()
        }
      })
    },
    [reducedMotion, slide]
  )

  const forget = useCallback(() => {
    slide.value = 1
    setPage(null)
  }, [slide])

  /** Open without the slide, e.g. a page a deep link lands on. */
  const show = useCallback(
    (key: Key) => {
      slide.value = 0
      setPage(key)
    },
    [slide]
  )

  return { page, open, close, closeThen, forget, show, slide, reducedMotion }
}

export type OptionPagerControls<Key extends string> = ReturnType<typeof useOptionPager<Key>>

// Keep the main sheet laid out under its page so opening or closing it cannot change drawer height.
export function OptionPager(props: {
  pager: { slide: SharedValue<number>; reducedMotion: boolean }
  main: ReactNode
  page: ReactNode | null
  /** Fills a screen instead of sizing a sheet: the page covers the main view on the screen background. */
  fill?: boolean
}) {
  const styles = useThemedStyles(stylesSheet)
  const [width, setWidth] = useState(0)
  const [mainHeight, setMainHeight] = useState<number | null>(null)
  const { slide, reducedMotion } = props.pager
  // Web has no worklet plugin; mapper hooks need this explicit dependency list.
  const pageStyle = useAnimatedStyle(
    () =>
      reducedMotion
        ? { opacity: 1 - slide.value, transform: [{ translateX: 0 }] }
        : { opacity: 1, transform: [{ translateX: slide.value * width }] },
    [slide, width, reducedMotion]
  )
  // The main list drifts left and dims under the page, like the screen under an iOS push.
  const under = reducedMotion ? 0 : 1
  const mainStyle = useAnimatedStyle(
    () => ({
      transform: [{ translateX: -(1 - slide.value) * PUSH_UNDER_SHIFT * width * under }]
    }),
    [slide, width, under]
  )
  const dimStyle = useAnimatedStyle(
    () => ({ opacity: (1 - slide.value) * PUSH_UNDER_DIM * under }),
    [slide, under]
  )
  const pageOpen = props.page !== null
  if (props.fill) {
    return (
      <View style={styles.fill} onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
        <Animated.View
          style={[styles.fill, mainStyle]}
          pointerEvents={pageOpen ? 'none' : 'auto'}
          aria-hidden={pageOpen}
        >
          {props.main}
          {pageOpen && <Animated.View pointerEvents="none" style={[styles.dim, dimStyle]} />}
        </Animated.View>
        {pageOpen && (
          <Animated.View style={[styles.fillPage, pageStyle]}>{props.page}</Animated.View>
        )}
      </View>
    )
  }
  return (
    <View
      style={[styles.pager, pageOpen && mainHeight !== null && { minHeight: mainHeight }]}
      onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
    >
      <Animated.View
        style={[pageOpen && styles.underlay, mainStyle]}
        // Measured while under a page too, so a change behind the page does not jump on the way out.
        onLayout={(event) => setMainHeight(event.nativeEvent.layout.height)}
        pointerEvents={pageOpen ? 'none' : 'auto'}
        aria-hidden={pageOpen}
      >
        {props.main}
        {pageOpen && <Animated.View pointerEvents="none" style={[styles.dim, dimStyle]} />}
      </Animated.View>
      {pageOpen && <Animated.View style={[styles.page, pageStyle]}>{props.page}</Animated.View>}
    </View>
  )
}

type LeavingLevel = {
  /** Its layer's key: a level reopened while it leaves gets a fresh one, so it starts anew. */
  key: string
  node: ReactNode
  push: boolean
  height: number
  /** Turns back the slide still running between the same two levels, from where it is. */
  reverse: boolean
}

/** Swaps the level it shows with the pager's push: a deeper `level` slides in over the one it leaves, a
 *  shallower one comes back from under the one sliding away, and one at the same depth replaces it going
 *  forward. Both stay mounted while they move, so neither loses its state or reads again. */
export function PushLevels(props: {
  level: string
  depth: number
  children: ReactNode
  /** Gives up height to a capped static sheet, so a level's own list can scroll. */
  shrink?: boolean
}) {
  const styles = useThemedStyles(stylesSheet)
  const reducedMotion = useReduceMotion()
  const shown = useRouteShown()
  const [width, setWidth] = useState(0)
  const [current, setCurrent] = useState({
    level: props.level,
    depth: props.depth,
    key: `${props.level}#0`,
    opens: 0
  })
  const [leaving, setLeaving] = useState<LeavingLevel | null>(null)
  // What the shown level last drew, and how tall, for drawing it on its way out.
  const drawn = useRef({ node: props.children, height: 0 })
  useLayoutEffect(() => {
    drawn.current.node = props.children
  })
  if (props.level !== current.level) {
    const reverse = leaving !== null && leaving.key.startsWith(`${props.level}#`)
    // Only the level it covers comes back as it was; one that was closed opens afresh.
    const back = reverse && leaving?.push === true
    const opens = current.opens + 1
    setCurrent({
      level: props.level,
      depth: props.depth,
      key: back && leaving ? leaving.key : `${props.level}#${opens}`,
      opens
    })
    setLeaving({
      key: current.key,
      // react-doctor-disable-next-line react-doctor/no-ref-current-in-render
      node: drawn.current.node,
      // Back always returns to a shallower level, so a move at the same depth goes forward.
      push: props.depth >= current.depth,
      // react-doctor-disable-next-line react-doctor/no-ref-current-in-render
      height: drawn.current.height,
      reverse
    })
  }
  // As the pager's slide: 0 has the top level covering, 1 parks it one width to the right.
  const slide = useSharedValue(0)
  const finish = useCallback(
    (key: string) => setLeaving((now) => (now?.key === key ? null : now)),
    []
  )
  useLayoutEffect(() => {
    if (!leaving) {
      return
    }
    if (!leaving.reverse) {
      slide.value = leaving.push ? 1 : 0
    }
    const key = leaving.key
    slide.value = withTiming(leaving.push ? 0 : 1, pageTiming(reducedMotion), (finished) => {
      if (finished) {
        runOnJS(finish)(key)
      }
    })
  }, [leaving, reducedMotion, slide, finish])
  const topStyle = useAnimatedStyle(
    () =>
      reducedMotion
        ? { opacity: 1 - slide.value, transform: [{ translateX: 0 }] }
        : { opacity: 1, transform: [{ translateX: slide.value * width }] },
    [slide, width, reducedMotion]
  )
  const under = reducedMotion ? 0 : 1
  const underStyle = useAnimatedStyle(
    () => ({ transform: [{ translateX: -(1 - slide.value) * PUSH_UNDER_SHIFT * width * under }] }),
    [slide, width, under]
  )
  const dimStyle = useAnimatedStyle(
    () => ({ opacity: (1 - slide.value) * PUSH_UNDER_DIM * under }),
    [slide, under]
  )
  const layer = (key: string, node: ReactNode, top: boolean, moving: boolean) => (
    <Animated.View
      key={key}
      style={[
        !moving && props.shrink && styles.shrink,
        // Each covers the whole column while they move: the shorter one would show the other below it.
        moving ? styles.leaving : leaving && { minHeight: leaving.height },
        leaving && styles.moving,
        leaving ? (top ? topStyle : underStyle) : null
      ]}
      pointerEvents={moving ? 'none' : 'auto'}
      aria-hidden={moving}
      onLayout={
        moving ? undefined : (event) => (drawn.current.height = event.nativeEvent.layout.height)
      }
    >
      {/* A level on its way out is covered: its Back claims fall through and its clocks rest. */}
      <RouteShownContext.Provider value={shown && !moving}>{node}</RouteShownContext.Provider>
      {leaving && !top && <Animated.View pointerEvents="none" style={[styles.dim, dimStyle]} />}
    </Animated.View>
  )
  const arriving = layer(current.key, props.children, leaving?.push ?? false, false)
  return (
    <View
      style={[
        styles.levels,
        props.shrink && styles.shrink,
        leaving && { minHeight: leaving.height }
      ]}
      onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
    >
      {/* Always a keyed list, so a level keeps its instance as it starts or stops moving. */}
      {!leaving
        ? [arriving]
        : leaving.push
          ? [layer(leaving.key, leaving.node, false, true), arriving]
          : [arriving, layer(leaving.key, leaving.node, true, true)]}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  pager: { overflow: 'hidden' },
  underlay: { position: 'absolute', top: 0, left: 0, right: 0 },
  page: { flexGrow: 1, backgroundColor: colors.sheetSurface },
  dim: { ...StyleSheet.absoluteFill, backgroundColor: '#000' },
  fill: { flex: 1, overflow: 'hidden' },
  levels: { overflow: 'hidden' },
  shrink: { flexShrink: 1, minHeight: 0 },
  leaving: { ...StyleSheet.absoluteFill },
  // Opaque while two levels overlap, as the pager's page is.
  moving: { backgroundColor: colors.sheetSurface },
  fillPage: { ...StyleSheet.absoluteFill, backgroundColor: colors.bgBase }
}))
