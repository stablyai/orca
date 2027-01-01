import { useCallback, useContext, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import {
  Platform,
  StyleSheet,
  View,
  type HostInstance,
  type StyleProp,
  type ViewStyle
} from 'react-native'
import Animated, {
  Easing,
  ReduceMotion,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming
} from 'react-native-reanimated'
import {
  PUSH_CURVE,
  PUSH_SLIDE_MS,
  PUSH_UNDER_DIM,
  PUSH_UNDER_SHIFT,
  swipeSettle
} from '../../navigation/push-motion'
import { useInnerPageSwipe, type InnerPageSwipe } from '../../navigation/use-inner-page-swipe'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { RouteLeftContext, RouteShownContext, useRouteShown } from '../../navigation/route-shown'
import { GLASS_ON } from '../glass/glass-surface'
import { layout } from '../../theme/mobile-theme'
import { REDUCED_MOTION_FADE_MS } from '../motion/sheet-motion-values'
import {
  CoveredSheetPage,
  PagerScrollContext,
  SheetFillContext
} from '../nav-bar/sheet-page-scroll'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { KeyedBottomDrawer } from './keyed-bottom-drawer'
import { useBesideStart } from '../../layout/list-beside'
import { NavRailTab } from '../../layout/nav-rail-scope'
import { InsideBottomDrawerContext } from './bottom-drawer-modal-host-scope'
import type { MountedBottomDrawerProps } from './mounted-bottom-drawer'

type Props = {
  visible: boolean
  onClose: () => void
  onDismissChange?: (dismissing: boolean) => void
  onAfterClose?: () => void
  onLeave?: MountedBottomDrawerProps['onLeave']
  children: ReactNode
  /** False while a commit is in flight: no swipe, backdrop tap or Back closes it. */
  dismissible?: boolean
  /** Asked for a close `dismissible` holds back, e.g. to offer dropping unsaved edits. */
  onDismissBlocked?: () => void
  /** Stands in the content's place while set, e.g. whether to drop unsaved edits. */
  question?: ReactNode
  dragContentToDismiss?: boolean
  contentScrollable?: boolean
  // Stable outer frame keeps docked input above keyboard while results reflow; content-sized sheets move it on every list change.
  fillAvailable?: boolean
  // Pin outer sheet under fill picker without extra touches, backdrop or keyboard lift.
  interactive?: boolean
  zIndex?: number
  scrollResetKey?: string | null
  edgeToEdge?: boolean
  fullWidth?: MountedBottomDrawerProps['fullWidth']
  /** Floats over the sheet's foot and stays put as it slides; it pads the bottom safe area itself. */
  footer?: ReactNode
  position?: MountedBottomDrawerProps['position']
} & Pick<MountedBottomDrawerProps, 'onBack' | 'fillRatio' | 'surface'>

const SHOWN = 'shown'
const sheetKey = () => SHOWN

export function BottomDrawer({
  visible,
  onClose,
  onAfterClose,
  question,
  children,
  ...drawerProps
}: Props) {
  // Closed drawers render nothing to avoid Reanimated/Gesture setup in hot paths even when parent mounts them.
  return (
    <KeyedBottomDrawer
      {...drawerProps}
      sheet={visible ? SHOWN : null}
      sheetKey={sheetKey}
      onClose={onClose}
      onAfterClose={onAfterClose}
    >
      {() => question ?? children}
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

/** The page's slide to `to`: the push's own, or on from a swipe that let go at `speed`. */
function slideTo(
  to: 0 | 1,
  speed: number | null,
  reducedMotion: boolean,
  done: (finished?: boolean) => void
) {
  return speed === null
    ? withTiming(to, pageTiming(reducedMotion), done)
    : withSpring(to, swipeSettle(speed), done)
}

// Its own layer while it moves, so no step repaints the page. ViewStyle doesn't name willChange.
const LIFTED: StyleProp<ViewStyle & { willChange?: string }> = Platform.select({
  web: { willChange: 'transform' }
})

export function useOptionPager<Key extends string>() {
  const reducedMotion = useReduceMotion()
  const [page, setPage] = useState<Key | null>(null)
  // 0 shows the page; 1 parks it one width to the right.
  const slide = useSharedValue(1)
  const swipe = useRef<InnerPageSwipe>({ closing: false, speed: null })

  const open = useCallback(
    (key: Key) => {
      swipe.current = { closing: false, speed: null }
      slide.value = 1
      setPage(key)
      slide.value = withTiming(0, pageTiming(reducedMotion))
    },
    [reducedMotion, slide]
  )
  /** Close, then run `after` once the page is gone, e.g. to clear what it showed. */
  const closeThen = useCallback(
    (after: (() => void) | null) => {
      const { speed } = swipe.current
      swipe.current = { closing: true, speed: null }
      slide.value = slideTo(1, speed, reducedMotion, (finished) => {
        'worklet'
        if (finished) {
          runOnJS(setPage)(null)
          if (after) {
            runOnJS(after)()
          }
        }
      })
    },
    [reducedMotion, slide]
  )
  const close = useCallback(() => closeThen(null), [closeThen])

  const forget = useCallback(() => {
    slide.value = 1
    setPage(null)
  }, [slide])

  /** Open without the slide, e.g. a page a deep link lands on. */
  const show = useCallback(
    (key: Key) => {
      swipe.current = { closing: false, speed: null }
      slide.value = 0
      setPage(key)
    },
    [slide]
  )

  return { page, open, close, closeThen, forget, show, slide, swipe, reducedMotion }
}

export type OptionPagerControls<Key extends string> = ReturnType<typeof useOptionPager<Key>>

/** Opens a page at the top of the scroll view it shares with the main list, and holds the list where it
 *  was seen; the list is `offset - place` out of the way while `place` is set. */
function usePagePlace(pageOpen: boolean) {
  const scroll = useContext(PagerScrollContext)
  const place = useSharedValue<number | null>(null)
  const ownOffset = useSharedValue(0)
  useLayoutEffect(() => {
    if (!scroll || pageOpen === (place.value !== null)) {
      return
    }
    const left = place.value ?? 0
    place.value = pageOpen ? scroll.offset.value : null
    scroll.scrollTo(left)
  }, [pageOpen, place, scroll])
  return { place, offset: scroll?.offset ?? ownOffset }
}

// Keep the main sheet laid out under its page so opening or closing it cannot change drawer height.
export function OptionPager(props: {
  pager: Pick<OptionPagerControls<string>, 'slide' | 'swipe' | 'reducedMotion'>
  main: ReactNode
  page: ReactNode | null
  /** Fills a screen instead of sizing a sheet: the page covers the main view on the screen background. */
  fill?: boolean
  /** With `fill`, inside a sheet's side margin: the pages slide over it and keep it themselves. */
  inset?: boolean
  /** With `fill`: the page stands beside the main view's own list, which stays in use. Open it with `show`. */
  beside?: boolean
}) {
  const styles = useThemedStyles(stylesSheet)
  const [width, setWidth] = useState(0)
  const [mainHeight, setMainHeight] = useState<number | null>(null)
  // The most a sheet shows at once: held any taller, a short page could be scrolled out of sight.
  const sheetRoom = useContext(SheetFillContext)?.height ?? Infinity
  const { slide, swipe, reducedMotion } = props.pager
  const pageOpen = props.page !== null
  const box = useRef<HostInstance>(null)
  const [held, setHeld] = useState(false)
  const { beside = false } = props
  const { start } = useBesideStart()
  useInnerPageSwipe({ box, slide, swipe, onHold: setHeld }, pageOpen && !reducedMotion && !beside)
  useLayoutEffect(() => {
    // A Back swipe that brought the list back leaves the page where the finger let go.
    if (beside && pageOpen) {
      slide.value = 0
    }
  }, [beside, pageOpen, slide])
  const screenLeft = useContext(RouteLeftContext)
  const pageLeft = useCallback(() => screenLeft() || swipe.current.closing, [screenLeft, swipe])
  const page = <RouteLeftContext value={pageLeft}>{props.page}</RouteLeftContext>
  const inSheet = useContext(InsideBottomDrawerContext)
  const lifted = held && LIFTED
  // A page that fills a screen scrolls itself.
  const { place, offset } = usePagePlace(pageOpen && !props.fill)
  // Web has no worklet plugin; mapper hooks need this explicit dependency list.
  const pageStyle = useAnimatedStyle(
    () =>
      reducedMotion
        ? { opacity: 1 - slide.value, transform: [{ translateX: 0 }] }
        : { opacity: 1, transform: [{ translateX: slide.value * width }] },
    [slide, width, reducedMotion]
  )
  // The main list drifts left and dims under the page, like the screen under an iOS push.
  const under = reducedMotion || beside ? 0 : 1
  const mainStyle = useAnimatedStyle(
    () => ({
      opacity: GLASS_ON && !props.fill ? slide.value : 1,
      transform: [
        { translateX: -(1 - slide.value) * PUSH_UNDER_SHIFT * width * under },
        { translateY: place.value === null ? 0 : offset.value - place.value }
      ]
    }),
    [slide, width, under, place, offset, props.fill]
  )
  const dimStyle = useAnimatedStyle(
    () => ({ opacity: (1 - slide.value) * PUSH_UNDER_DIM * under }),
    [slide, under]
  )
  if (props.fill) {
    return (
      <View
        ref={box}
        style={[styles.fill, props.inset && styles.overGutter]}
        onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
      >
        <Animated.View
          style={[styles.fill, props.inset && styles.gutter, lifted, mainStyle]}
          pointerEvents={pageOpen && !beside ? 'none' : 'auto'}
          aria-hidden={pageOpen && !beside}
        >
          <NavRailTab shown={!pageOpen}>{props.main}</NavRailTab>
          {pageOpen && <Animated.View pointerEvents="none" style={[styles.dim, dimStyle]} />}
        </Animated.View>
        {pageOpen && (
          <Animated.View
            style={[
              styles.fillPage,
              beside && { left: start },
              props.inset && [styles.gutter, inSheet ? styles.moving : styles.movingPage],
              lifted,
              pageStyle
            ]}
          >
            {page}
          </Animated.View>
        )}
      </View>
    )
  }
  return (
    <View
      ref={box}
      style={[
        styles.pager,
        styles.overGutter,
        pageOpen && mainHeight !== null && { minHeight: Math.min(mainHeight, sheetRoom) }
      ]}
      onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
    >
      <Animated.View
        style={[styles.gutter, pageOpen && styles.underlay, lifted, mainStyle]}
        // Measured while under a page too, so a change behind the page does not jump on the way out.
        onLayout={(event) => setMainHeight(event.nativeEvent.layout.height)}
        pointerEvents={pageOpen ? 'none' : 'auto'}
        aria-hidden={pageOpen}
      >
        {props.main}
        {pageOpen && !GLASS_ON && (
          <Animated.View pointerEvents="none" style={[styles.dim, dimStyle]} />
        )}
      </Animated.View>
      {pageOpen && (
        <Animated.View style={[styles.gutter, styles.page, lifted, pageStyle]}>
          {page}
        </Animated.View>
      )}
    </View>
  )
}

/** A level as it last showed: what it drew, how tall, and how far down its scroll view was. */
type DrawnLevel = {
  level: string
  depth: number
  /** Its layer's key: a level opened again after it closed gets a fresh one, so it starts anew. */
  key: string
  node: ReactNode
  height: number
  scroll: number
}

type LeavingLevel = DrawnLevel & {
  push: boolean
  /** Where the shared scroll view goes for the level taking its place. */
  scrollTo: number
  /** Goes on from where a swipe, or the slide still running between the same two levels, has it. */
  reverse: boolean
}

/** Swaps the level it shows with the pager's push: a deeper `level` slides in over the one it leaves, a
 *  shallower one comes back from under the one sliding away, and one at the same depth replaces it going
 *  forward. The levels under the shown one stay mounted, so Back finds them as they were left. */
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
  const pageScroll = useContext(PagerScrollContext)
  const [width, setWidth] = useState(0)
  const [current, setCurrent] = useState({
    level: props.level,
    depth: props.depth,
    key: `${props.level}#0`,
    opens: 0
  })
  // Shallowest first.
  const [covered, setCovered] = useState<DrawnLevel[]>([])
  const [leaving, setLeaving] = useState<LeavingLevel | null>(null)
  // Where the shared scroll view was as a swipe began to pull the top level off the one under it.
  const [pulledAt, setPulledAt] = useState<number | null>(null)
  // What the shown level last drew, for drawing it on its way out.
  const drawn = useRef(props.children)
  // By layer: a level that comes back at its old size is not measured again.
  const heights = useRef<Record<string, number>>({})
  useLayoutEffect(() => {
    drawn.current = props.children
  })
  if (props.level !== current.level) {
    const reverse = leaving?.level === props.level
    // Back always returns to a shallower level, so a move at the same depth goes forward.
    const push = props.depth >= current.depth
    // Only a level it covers comes back as it was; one that was closed opens afresh.
    const back =
      covered.find((entry) => entry.level === props.level) ??
      (reverse && leaving?.push ? leaving : undefined)
    const opens = current.opens + 1
    const drew = {
      ...current,
      // react-doctor-disable-next-line react-doctor/no-ref-current-in-render
      node: drawn.current,
      // react-doctor-disable-next-line react-doctor/no-ref-current-in-render
      height: heights.current[current.key] ?? 0,
      scroll: pageScroll?.offset.value ?? 0
    }
    setCurrent({
      level: props.level,
      depth: props.depth,
      key: back?.key ?? `${props.level}#${opens}`,
      opens
    })
    setCovered([...covered, drew].filter((entry) => entry.depth < props.depth))
    setLeaving({
      ...drew,
      push,
      scrollTo: back?.scroll ?? 0,
      reverse: reverse || (pulledAt !== null && !push)
    })
    setPulledAt(null)
  }
  // As the pager's slide: 0 has the top level covering, 1 parks it one width to the right.
  const slide = useSharedValue(0)
  const swipe = useRef<InnerPageSwipe>({ closing: false, speed: null })
  const box = useRef<HostInstance>(null)
  const insideSheet = useContext(InsideBottomDrawerContext)
  const beneath = leaving ? undefined : covered.at(-1)
  // A slide shows the wrong level to pull on when Back would not return to the one it leaves.
  const closing = leaving !== null && covered.at(-1)?.key !== leaving.key
  // Through every slide too, so a page around this one never takes a swipe begun during it.
  useInnerPageSwipe(
    {
      box,
      slide,
      swipe,
      onHold: (held) => {
        setPulledAt(held ? (pageScroll?.offset.value ?? 0) : null)
        // Home again from a swipe that caught the level on its way in.
        if (!held) {
          setLeaving((now) => (now?.push ? null : now))
        }
      }
    },
    (leaving !== null || beneath !== undefined) && !reducedMotion
  )
  // The level a swipe is showing, held in view where it was seen.
  const pulled =
    beneath && pulledAt !== null ? { level: beneath, top: pulledAt - beneath.scroll } : null
  const finish = useCallback(
    (key: string) => setLeaving((now) => (now?.key === key ? null : now)),
    []
  )
  useLayoutEffect(() => {
    swipe.current.closing = closing
    if (!leaving) {
      return
    }
    pageScroll?.scrollTo(leaving.scrollTo)
    if (!leaving.reverse) {
      slide.value = leaving.push ? 1 : 0
    }
    const key = leaving.key
    const speed = leaving.push ? null : swipe.current.speed
    swipe.current.speed = null
    slide.value = slideTo(leaving.push ? 0 : 1, speed, reducedMotion, (finished) => {
      'worklet'
      if (finished) {
        runOnJS(finish)(key)
      }
    })
  }, [leaving, closing, pageScroll, reducedMotion, slide, finish])
  const topStyle = useAnimatedStyle(
    () =>
      reducedMotion
        ? { opacity: 1 - slide.value, transform: [{ translateX: 0 }] }
        : { opacity: 1, transform: [{ translateX: slide.value * width }] },
    [slide, width, reducedMotion]
  )
  const under = reducedMotion ? 0 : 1
  const underStyle = useAnimatedStyle(
    () => ({
      opacity: GLASS_ON ? slide.value : 1,
      transform: [{ translateX: -(1 - slide.value) * PUSH_UNDER_SHIFT * width * under }]
    }),
    [slide, width, under]
  )
  const dimStyle = useAnimatedStyle(
    () => ({ opacity: (1 - slide.value) * PUSH_UNDER_DIM * under }),
    [slide, under]
  )
  const layer = (key: string, node: ReactNode, top: boolean, away?: DrawnLevel) => {
    const moving =
      (leaving !== null || pulled !== null) &&
      (away === undefined || away === leaving || away === pulled?.level)
    return (
      <Animated.View
        key={key}
        style={[
          away ? !moving && styles.covered : props.shrink && styles.shrink,
          // Each covers the whole column while they move: the shorter one would show the other below it.
          leaving &&
            moving &&
            // The scroll view goes to the arriving level's place; the leaving one stays where it was seen.
            (away
              ? [styles.leaving, { top: leaving.scrollTo - away.scroll }]
              : { minHeight: leaving.height }),
          pulled &&
            moving &&
            (away
              ? [styles.leaving, { top: pulled.top }]
              : // A sheet keeps its height under the finger; Back eases it to the level it shows.
                !insideSheet && { minHeight: pulled.top + pulled.level.height }),
          moving && [styles.moving, LIFTED],
          moving && (top ? topStyle : underStyle)
        ]}
        // Never 'auto': on the page that takes taps again inside a level that is leaving.
        pointerEvents={away ? 'none' : undefined}
        aria-hidden={away !== undefined}
      >
        {/* Its own box, so a state view fills the level it is in and not the taller one leaving. */}
        <View
          style={[styles.gutter, props.shrink && styles.shrink, away && { height: away.height }]}
          onLayout={
            away
              ? undefined
              : (event) => {
                  heights.current[key] = event.nativeEvent.layout.height
                }
          }
        >
          {/* A level under another is covered: its Back claims fall through and its clocks rest. */}
          <RouteShownContext.Provider value={shown && !away}>
            <CoveredSheetPage covered={away !== undefined}>{node}</CoveredSheetPage>
          </RouteShownContext.Provider>
        </View>
        {moving && !top && !GLASS_ON && (
          <Animated.View pointerEvents="none" style={[styles.dim, dimStyle]} />
        )}
      </Animated.View>
    )
  }
  return (
    <View
      ref={box}
      style={[
        styles.levels,
        styles.overGutter,
        props.shrink && styles.shrink,
        leaving && { minHeight: leaving.height }
      ]}
      onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
    >
      {/* Always a keyed list, so a level keeps its instance as it starts or stops moving. */}
      {[
        ...covered
          .filter((entry) => entry.key !== leaving?.key)
          .map((entry) => layer(entry.key, entry.node, false, entry)),
        leaving?.push ? layer(leaving.key, leaving.node, false, leaving) : null,
        layer(current.key, props.children, leaving?.push ?? pulled !== null),
        leaving && !leaving.push ? layer(leaving.key, leaving.node, true, leaving) : null
      ]}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  pager: { overflow: 'hidden' },
  // Pages slide over the side margin of the sheet around them, and keep it themselves.
  overGutter: { marginHorizontal: -layout.groupInset },
  gutter: { paddingHorizontal: layout.groupInset },
  underlay: { position: 'absolute', top: 0, left: 0, right: 0 },
  // Clear on glass, where the level under it fades out instead of being covered.
  page: { flexGrow: 1, backgroundColor: GLASS_ON ? undefined : colors.sheetSurface },
  dim: { ...StyleSheet.absoluteFill, backgroundColor: '#000' },
  fill: { flex: 1, overflow: 'hidden' },
  // Clips without becoming a scroller, so a level's bar can stay at the top of the page's own scroll view.
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: react-native-web passes this CSS value through; web only.
  levels: { overflow: Platform.OS === 'web' ? ('clip' as 'hidden') : 'hidden' },
  shrink: { flexShrink: 1, minHeight: 0 },
  leaving: { ...StyleSheet.absoluteFill },
  // Laid out at its own size, so a list inside keeps its place; the page also takes the focus out of it.
  covered: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    opacity: 0,
    ...Platform.select({ web: { visibility: 'hidden' } })
  },
  // Opaque while two levels overlap, as the pager's page is.
  moving: { backgroundColor: GLASS_ON ? undefined : colors.sheetSurface },
  // Over a whole screen rather than in a sheet.
  movingPage: { backgroundColor: GLASS_ON ? undefined : colors.panelPage },
  fillPage: { ...StyleSheet.absoluteFill, backgroundColor: colors.bgBase }
}))
