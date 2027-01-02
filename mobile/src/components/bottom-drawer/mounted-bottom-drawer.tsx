import {
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import {
  View,
  Pressable,
  useWindowDimensions,
  ScrollView,
  Keyboard,
  Platform,
  type HostInstance,
  type ScrollViewInstance
} from 'react-native'
import { GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler'
import Animated, { useSharedValue, useAnimatedStyle } from 'react-native-reanimated'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { spacing } from '../../theme/mobile-theme'
import { SHEET_FLOAT_GAP, spaceUnderSheet } from './bottom-drawer-constants'
import { AutoHeight } from '../motion/AutoHeight'
import { SECOND_TAP_MS } from '../motion/sheet-motion-values'
import {
  bottomDrawerOffset,
  bottomDrawerScrim,
  bottomDrawerTravel
} from './bottom-drawer-drag-motion'
import { bottomDrawerStylesSheet } from './bottom-drawer-styles'
import { SheetTopFade } from './sheet-top-fade'
import { useSheetContentPullDown } from './sheet-content-pull-down'
import { useShrinkingSheet } from './second-tap-guard'
import { HoldTapsContext, useTapHold } from './tap-hold'
import {
  DrawerPageBackContext,
  RevealInDrawerContext,
  useBottomDrawerModalHost,
  useDrawerBack
} from './bottom-drawer-modal-host-scope'
import {
  PagerScrollContext,
  SheetFillContext,
  type PagerScroll
} from '../nav-bar/sheet-page-scroll'
import { useWindowLayout } from '../../layout/responsive-layout'
import { useWindowSafeAreaInsets } from '../../layout/side-safe-area'
import { RouteModal } from '../../navigation/route-modal'
import { stretchDoubleTap } from '../../platform/repeat-tap'
import {
  hideDrawer,
  showDrawer,
  useBottomDrawerDrag,
  useDrawerDismissal,
  useDrawerPosition,
  type DrawerPosition
} from './use-bottom-drawer-drag'
import { useDrawerPageLayers } from './drawer-progress-motion'
import { useBottomDrawerKeyboard } from './use-bottom-drawer-keyboard'
import { useFocusHandBack } from './use-focus-hand-back'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { useThemedStyles } from '../../theme/themed-styles'

// The grabber row above the content: its padding plus the 5 pt bar.
const HANDLE_AREA_HEIGHT = spacing.sm + 5 + spacing.md

export type MountedBottomDrawerProps = {
  visible: boolean
  onClose: () => void
  /** A user dismissal starts or the drawer reopens by drag or request. */
  onDismissChange?: (dismissing: boolean) => void
  /** Runs as the sheet starts to leave, by any way out, so the field it took the focus from can have it
   *  back and the keyboard rises as the sheet goes. A native Modal holds the focus until it is gone. */
  onLeave?: () => void
  onHidden: () => void
  children: ReactNode
  dragContentToDismiss?: boolean
  contentScrollable?: boolean
  fillAvailable?: boolean
  // Pinned-under sheet preserves size but must not receive touches, backdrop or keyboard lift.
  interactive?: boolean
  /** False holds the sheet up while it works: Back, the backdrop and drags leave it in place. */
  dismissible?: boolean
  /** Told of a close `dismissible` held back; a pulled sheet springs back as it is. */
  onDismissBlocked?: () => void
  /** Consulted by Back before it closes: true means it went somewhere else (up a level) and the sheet stays. */
  onBack?: () => boolean
  zIndex?: number
  /** When this changes to a non-null value the content scrolls back to its top, e.g. a new page. */
  scrollResetKey?: string | null
  /** The content runs to the sheet's edges and under its grabber, e.g. a picture across the top. */
  edgeToEdge?: boolean
  /** The whole width on a tablet too, for content that wants the room, e.g. a chart. */
  fullWidth?: boolean
  /** False leaves the screen behind undimmed, for a sheet whose changes show there. */
  dimsBackground?: boolean
  /** With fillAvailable, the share of the screen's height the sheet takes; unset fills to the status bar. */
  fillRatio?: number
  /** 'chat' paints the chat canvas edge to edge, for a sheet that shows a transcript. */
  surface?: 'sheet' | 'chat'
  /** Floats over the sheet's foot and stays put as it slides (within horizontal safe areas); it pads the bottom safe area itself. */
  footer?: ReactNode
  /** Shared by drawers that take each other's place, so the next one carries on from where the last was. */
  position?: DrawerPosition
}

export function MountedBottomDrawer({
  visible,
  onClose,
  onDismissChange,
  onLeave,
  onHidden,
  children,
  dragContentToDismiss = true,
  contentScrollable = true,
  fillAvailable = false,
  interactive = true,
  dismissible = true,
  onDismissBlocked,
  onBack,
  zIndex = 1000,
  scrollResetKey = null,
  dimsBackground = true,
  fillRatio,
  surface = 'sheet',
  edgeToEdge = false,
  fullWidth = false,
  footer,
  position
}: MountedBottomDrawerProps) {
  const styles = useThemedStyles(bottomDrawerStylesSheet)
  const t = useMobileTranslation()
  const own = useDrawerPosition()
  const { progress, fade } = position ?? own
  const reducedMotion = useReduceMotion()
  const motion = useMemo(() => ({ progress, fade, reducedMotion }), [progress, fade, reducedMotion])
  const scrollOffsetY = useSharedValue(0)
  const scrollRef = useRef<ScrollViewInstance>(null)
  const [overflows, setOverflows] = useState(false)
  // Counted: one page's bar can still be leaving as the next comes.
  const [bars, setBars] = useState(0)
  const fadesTop = !overflows && bars === 0
  const pagerScroll = useMemo<PagerScroll>(
    () => ({
      offset: scrollOffsetY,
      scrollTo: (y) => {
        scrollRef.current?.scrollTo({ y, animated: false })
        // Any other place comes back as a scroll event, held to what the content allows.
        if (y === 0) {
          scrollOffsetY.value = 0
        }
      },
      setOverflows,
      holdTop: () => {
        setBars((count) => count + 1)
        return () => setBars((count) => count - 1)
      }
    }),
    [scrollOffsetY]
  )
  // Counted: one page that fills the sheet can still be leaving as the next takes its place.
  const [fillPages, setFillPages] = useState(0)
  const holdFill = useCallback(() => {
    setFillPages((count) => count + 1)
    return () => setFillPages((count) => count - 1)
  }, [])
  const contentDrags = fillPages === 0
  useEffect(() => {
    if (scrollResetKey !== null) {
      pagerScroll.scrollTo(0)
    }
  }, [pagerScroll, scrollResetKey])
  const [footerHeight, setFooterHeight] = useState(0)
  const { width: screenWidth, height: screenHeight } = useWindowDimensions()
  const sheetHeight = useSharedValue(screenHeight)
  const shrinking = useShrinkingSheet()
  const insets = useWindowSafeAreaInsets()
  const focus = useFocusHandBack(visible, onLeave, onDismissChange)
  const { leaving } = focus
  const {
    lift: keyboardOffset,
    move: keyboardMove,
    cleared
  } = useBottomDrawerKeyboard({
    // Only top interactive sheet owns keyboard inset/lift; pinned-under sheet stays laid out without moving.
    follows: visible && !leaving && interactive,
    bottomInset: insets.bottom,
    fillAvailable
  })
  // Cap/center tablet width while retaining phone’s bottom anchor and drag/keyboard transforms.
  const { isWideLayout, modalMaxWidth } = useWindowLayout()
  const insideModalHost = useBottomDrawerModalHost() !== null
  const stageHeight = screenHeight
  const floats = !fillAvailable
  const tapHold = useTapHold()
  const contentTouches = tapHold.held ? 'none' : undefined
  // Registered before the open effect below runs, so the page's first open is on the compositor.
  const pageLayers = useDrawerPageLayers({
    progress,
    fade,
    sheetHeight,
    lift: keyboardOffset,
    screenHeight: stageHeight
  })

  // Remount on picker handback to heal stale native view binding; unchanged/nudged shared-value writes cannot repaint (device-verified).
  // Pinned sheet holds target progress while covered; seed fresh view from authoritative shared values because swap 166ms precedes enter animation 180ms.
  const [windowEpoch, setWindowEpoch] = useState(0)
  const wasInteractiveRef = useRef(interactive)
  useEffect(() => {
    const tookWindowBack = visible && interactive && !wasInteractiveRef.current
    wasInteractiveRef.current = interactive
    if (!tookWindowBack) {
      return
    }
    showDrawer(motion)
    // Pages have no native binding to heal, and a remount there paints one empty frame of the sheet.
    if (Platform.OS !== 'web') {
      setWindowEpoch((epoch) => epoch + 1)
    }
  }, [interactive, visible])

  useEffect(() => {
    // Both directions run from wherever the sheet is, so a reopen mid-close never jumps.
    if (visible) {
      scrollOffsetY.value = 0
      // The sheet is still passing under the finger that opened it.
      stretchDoubleTap(SECOND_TAP_MS)
      showDrawer(motion)
    } else {
      if (!onLeave) {
        Keyboard.dismiss()
      }
      hideDrawer(motion, () => tapHold.afterHold(onHidden))
    }
  }, [onHidden, visible])

  const dismissal = useDrawerDismissal(visible, focus.onDismissChange)
  const dismiss = useCallback(() => {
    // Never restart hide mid-close: cancellation prevents onHidden and leaves invisible Modal swallowing taps (Android Back).
    if (!visible) {
      return
    }
    if (!dismissible) {
      onDismissBlocked?.()
      return
    }
    if (!onLeave) {
      Keyboard.dismiss()
    }
    dismissal?.begin()
    hideDrawer(motion, onClose)
  }, [dismissible, onDismissBlocked, onClose, dismissal, motion, visible, onLeave])

  const back = (): void => {
    if (!(visible && dismissible && onBack?.())) {
      dismiss()
    }
  }

  // Top interactive sheet claims native/shell Back so Android closes drawer rather than screen; pinned-under sheet never owns key.
  const { claimPageBack, goBack } = useDrawerBack(visible && interactive, back)

  const { scrollHandler, scrollGesture, scrollMeasure, handlePanGesture, contentPanGesture } =
    useBottomDrawerDrag({
      ...motion,
      sheetHeight,
      screenHeight: stageHeight,
      scrollOffsetY,
      contentDrags,
      onDismiss: onClose,
      onDragDismissChange: dismissal?.onDrag,
      // A gesture in progress must not cancel the committed hide and strand its Modal.
      dismissible: visible && dismissible,
      onDismissBlocked: visible && !dismissible ? onDismissBlocked : undefined
    })

  const answersDismiss = dismissible || onDismissBlocked !== undefined
  useSheetContentPullDown(
    scrollRef,
    contentScrollable && dragContentToDismiss && contentDrags && interactive && answersDismiss
  )

  const drawerStyle = useAnimatedStyle(() => {
    // Fill layout already pads its foot by the inset; subtracting keyboardOffset again hides dock under keys.
    const keyboardShift = fillAvailable ? 0 : keyboardOffset.value
    const travel = bottomDrawerTravel(sheetHeight.value, stageHeight)
    return {
      opacity: fade.value,
      transform: [{ translateY: bottomDrawerOffset(progress.value, travel) - keyboardShift }]
    }
  }, [progress, fade, keyboardOffset, stageHeight, fillAvailable, sheetHeight])

  const backdropStyle = useAnimatedStyle(() => {
    const travel = bottomDrawerTravel(sheetHeight.value, stageHeight)
    return { opacity: fade.value * bottomDrawerScrim(progress.value, travel, sheetHeight.value) }
  }, [progress, fade, sheetHeight, stageHeight])

  // Use full-screen native Modal (own/shared) to escape nested ScrollView clipping; progress drives animationType:none so exit finishes before unmount.
  const handle = (
    <GestureDetector gesture={handlePanGesture}>
      {/* Drag only: the backdrop is the one "Dismiss drawer" button a screen reader meets. */}
      <Animated.View
        style={[styles.handleHitArea, edgeToEdge && styles.handleOverContent]}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        aria-hidden
      >
        <View style={[styles.handle, edgeToEdge && styles.handleOnPicture]} />
      </Animated.View>
    </GestureDetector>
  )

  // Content-sized sheets ease to a new height when what they show changes; fill sheets have a fixed one.
  const belowContent = footer ? footerHeight : spaceUnderSheet(insets.bottom, floats)
  const keysInFill = fillAvailable ? keyboardMove.inset : 0
  const foot = keysInFill > 0 && !footer ? spacing.sm : belowContent
  // Inside the scroller, so its rows run on to the sheet's lower edge; a footer floats there instead.
  const scrolledFoot = contentScrollable && !footer ? foot : 0
  const contentInset = !edgeToEdge && surface === 'sheet' && styles.contentInset
  const scrolledInset = [contentInset, { paddingBottom: scrolledFoot }]
  // Page: without enableContextMenu the detectors cancel contextmenu, and Android shows no Copy menu for selected text.
  const content = !contentScrollable ? (
    <View
      style={[contentInset, styles.staticContent, fillAvailable && styles.staticContentFill]}
      pointerEvents={contentTouches}
    >
      {children}
    </View>
  ) : dragContentToDismiss ? (
    <GestureDetector gesture={contentPanGesture} enableContextMenu>
      <Animated.View collapsable={false} style={styles.scrollFrame} pointerEvents={contentTouches}>
        <SheetTopFade list={scrollRef} enabled={fadesTop} />
        <GestureDetector gesture={scrollGesture} enableContextMenu>
          <Animated.ScrollView
            ref={scrollRef}
            style={overflows && styles.overflows}
            contentContainerStyle={scrolledInset}
            scrollEnabled={contentDrags}
            bounces={false}
            keyboardShouldPersistTaps="handled"
            onScroll={scrollHandler}
            {...scrollMeasure}
            scrollEventThrottle={16}
            showsVerticalScrollIndicator={false}
          >
            {children}
          </Animated.ScrollView>
        </GestureDetector>
      </Animated.View>
    </GestureDetector>
  ) : (
    <>
      <SheetTopFade list={scrollRef} enabled={fadesTop} />
      <ScrollView
        ref={scrollRef}
        style={overflows && styles.overflows}
        contentContainerStyle={scrolledInset}
        bounces={false}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        pointerEvents={contentTouches}
      >
        {children}
      </ScrollView>
    </>
  )

  const topGap =
    fillAvailable && fillRatio !== undefined
      ? Math.max(spacing.lg, stageHeight * (1 - fillRatio) - insets.top)
      : spacing.lg
  const sheetMaxHeight = Math.max(0, stageHeight - insets.top - topGap)
  const chrome = belowContent + (edgeToEdge ? 0 : HANDLE_AREA_HEIGHT)
  // A content-sized sheet rides the keyboard by translation, so its content gives that lift back; fill sheets keep theirs.
  const roomOver = (inset: number) =>
    Math.max(0, sheetMaxHeight - chrome - (fillAvailable ? 0 : inset))
  const contentCap = roomOver(cleared)
  const fill = useMemo(() => ({ height: contentCap, hold: holdFill }), [contentCap, holdFill])
  const viewport = useRef(contentCap)
  useLayoutEffect(() => {
    viewport.current = contentCap
  })
  const reveal = useCallback((row: HostInstance | null, header?: HostInstance | null) => {
    if (!row) {
      scrollRef.current?.scrollTo({ y: 0, animated: false })
      return
    }
    const content = scrollRef.current?.getInnerViewRef()
    if (!content) {
      return
    }
    const place = (covered: number) =>
      row.measureLayout(content, (_x, y, _width, height) => {
        if (y + height > viewport.current) {
          const middle = (covered + viewport.current) / 2
          scrollRef.current?.scrollTo({ y: y + height / 2 - middle, animated: false })
        }
      })
    if (header) {
      header.measure((_x, _y, _width, height) => place(height))
    } else {
      place(0)
    }
  }, [])
  const body = (
    <>
      {handle}
      <SheetFillContext.Provider value={fill}>
        <PagerScrollContext.Provider value={contentScrollable ? pagerScroll : null}>
          {fillAvailable ? (
            content
          ) : (
            <AutoHeight
              maxHeight={contentCap + scrolledFoot}
              keyboard={{ room: roomOver(keyboardMove.inset) + scrolledFoot, move: keyboardMove }}
            >
              {content}
            </AutoHeight>
          )}
        </PagerScrollContext.Provider>
      </SheetFillContext.Provider>
    </>
  )

  const overlay = (
    <Animated.View
      pointerEvents={(visible || tapHold.held) && interactive ? 'auto' : 'none'}
      style={[styles.overlay, { zIndex, elevation: zIndex }]}
      accessibilityViewIsModal={interactive}
      aria-modal={interactive}
      // VoiceOver's escape is Back: a sheet with onBack may step up a level before closing.
      onAccessibilityEscape={interactive ? back : undefined}
    >
      <GestureHandlerRootView {...focus.rootProps} style={styles.root}>
        {/* A pinned-under sheet keeps its dim, so a sheet stacked over it deepens the dim instead of flashing it. */}
        <Animated.View
          ref={pageLayers.backdropRef}
          style={[styles.backdrop, !dimsBackground && styles.backdropClear, backdropStyle]}
        >
          {/* Sheets carry no close button, so the dimmed backdrop is the screen reader's way out. */}
          {interactive ? (
            <Pressable
              style={styles.backdropPressable}
              disabled={!answersDismiss}
              onPress={({ nativeEvent }) => {
                const foot = fillAvailable ? 0 : keyboardOffset.value + SHEET_FLOAT_GAP
                const { pageX, pageY } = nativeEvent
                if (
                  !shrinking.covered({
                    fromCenter: pageX - screenWidth / 2,
                    overFoot: stageHeight - foot - pageY
                  })
                ) {
                  dismiss()
                }
              }}
              accessibilityRole="button"
              accessibilityLabel={t(
                'components.mountedBottomDrawer.dismissDrawer',
                'Dismiss drawer'
              )}
            />
          ) : null}
        </Animated.View>

        <View
          style={[styles.frame, { paddingLeft: insets.left, paddingRight: insets.right }]}
          pointerEvents="box-none"
        >
          <View style={styles.anchor} pointerEvents="box-none">
            {/* The page moves this view, so the footer stays where it is. */}
            <View
              ref={pageLayers.sheetRef}
              style={[styles.anchor, floats && styles.floatGap, isWideLayout && styles.anchorWide]}
              pointerEvents="box-none"
            >
              <Animated.View
                // Why: remount per window hand-back — see the windowEpoch effect.
                key={windowEpoch}
                // The sheet names itself so a check can find it without reading its styling.
                testID="bottom-drawer-sheet"
                style={[
                  styles.drawer,
                  fillAvailable ? styles.drawerFill : styles.drawerGlass,
                  floats && styles.drawerFloating,
                  surface === 'chat' && styles.drawerChat,
                  {
                    width: '100%',
                    maxWidth: isWideLayout && !fullWidth ? modalMaxWidth : undefined,
                    maxHeight: sheetMaxHeight,
                    // Fill keeps its height behind the keys, so nothing shows there while they rise; content-sized mode retains translateY shift.
                    height: fillAvailable ? sheetMaxHeight : undefined,
                    paddingBottom: keysInFill + foot - scrolledFoot
                  },
                  drawerStyle
                ]}
                onLayout={(event) => {
                  sheetHeight.value = event.nativeEvent.layout.height
                  shrinking.onSize(event.nativeEvent.layout)
                }}
              >
                <HoldTapsContext.Provider value={tapHold.hold}>{body}</HoldTapsContext.Provider>
                {floats ? null : (
                  <View
                    style={[
                      styles.bottomExtension,
                      surface === 'chat' && styles.bottomExtensionChat
                    ]}
                  />
                )}
              </Animated.View>
            </View>
          </View>
          {footer ? (
            <View
              style={[styles.footer, { paddingLeft: insets.left, paddingRight: insets.right }]}
              pointerEvents="box-none"
              onLayout={(event) => setFooterHeight(event.nativeEvent.layout.height)}
            >
              {footer}
            </View>
          ) : null}
        </View>
      </GestureHandlerRootView>
    </Animated.View>
  )

  const drawn = (
    <DrawerPageBackContext.Provider value={claimPageBack}>
      <RevealInDrawerContext.Provider value={reveal}>{overlay}</RevealInDrawerContext.Provider>
    </DrawerPageBackContext.Provider>
  )

  // Shared host owns sole Modal/Android Back; nested Modal would restore iOS presentation race.
  if (insideModalHost) {
    return drawn
  }

  return (
    <RouteModal
      visible
      transparent
      animationType="none"
      statusBarTranslucent
      trapsFocus={!leaving}
      onRequestClose={goBack}
    >
      {drawn}
    </RouteModal>
  )
}
