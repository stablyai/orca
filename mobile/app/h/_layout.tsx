import { useCallback, useEffect, useRef, useState } from 'react'
import {
  View,
  Keyboard,
  PanResponder,
  Platform,
  Pressable,
  StyleSheet,
  type HostInstance
} from 'react-native'
import Animated, { useAnimatedStyle, useSharedValue } from 'react-native-reanimated'
import { useGlobalSearchParams, usePathname } from 'expo-router'
import { themedStyleSheet, useThemedStyles } from '../../src/theme/themed-styles'
import { useResponsiveLayout } from '../../src/layout/responsive-layout'
import { useFoldSplit } from '../../src/layout/use-fold-split'
import {
  HOST_SIDEBAR_DEFAULT_WIDTH,
  HOST_SIDEBAR_MAX_WIDTH,
  HOST_SIDEBAR_MIN_WIDTH,
  loadHostSidebarWidth,
  saveHostSidebarWidth
} from '../../src/storage/preferences'
import { HostProtocolGate } from '../../src/components/host-connection/HostProtocolGate'
import { HostScreen } from '../../src/host-screen/HostScreen'
import { HostStack } from '../../src/navigation/host-stack'
import { RouteShownContext, useRouteShown } from '../../src/navigation/route-shown'
import { AgentSpinnerActiveContext } from '../../src/agents/presentation/agent-spinner-visibility'
import {
  HostSidebarRevealContext,
  hostSidebarOverlayWidth
} from '../../src/layout/host-sidebar-reveal'
import { useBackClaim } from '../../src/navigation/use-back-claim'
import { useMobileTranslation } from '../../src/i18n/use-mobile-translation'
import { useReduceMotion } from '../../src/platform/accessibility/use-reduced-motion'
import { hideDrawer, showDrawer } from '../../src/components/bottom-drawer/use-bottom-drawer-drag'
import {
  bottomDrawerOffset,
  bottomDrawerScrim,
  bottomDrawerTravel
} from '../../src/components/bottom-drawer/bottom-drawer-drag-motion'
import { HostAreaServingContext } from '../../src/mobile-web-shell/host-gates/host-area-serving'
import { usePageOwnsHostArea } from '../../src/mobile-web-shell/routing/page-owns-host-area'
import { isOverlayPageRoute } from '../../src/new-workspace/overlay-page-route'
import { MobileDictationHostProvider } from '../../src/dictation/mobile-dictation-host'
import { MobileDictationPillLayer } from '../../src/dictation/MobileDictationPill'

// Keep at least this much room for the detail pane when resizing the sidebar.
const MIN_DETAIL_WIDTH = 320
const RESIZE_EDGE_WIDTH = 24

// Clamp restored sidebar width to current window so a smaller device retains usable detail space.
function clampSidebarToWindow(width: number, windowWidth: number): number {
  const hardMax = Math.max(
    HOST_SIDEBAR_MIN_WIDTH,
    Math.min(HOST_SIDEBAR_MAX_WIDTH, windowWidth - MIN_DETAIL_WIDTH)
  )
  return Math.min(hardMax, Math.max(HOST_SIDEBAR_MIN_WIDTH, Math.round(width)))
}

function setInert(node: unknown, inert: boolean): void {
  if (typeof HTMLElement !== 'undefined' && node instanceof HTMLElement) {
    node.inert = inert
  }
}

export default function HostGroupLayout() {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  // Wide layout = tablet/foldable canvas (see responsive-layout-metrics).
  const { isWideLayout, width: windowWidth } = useResponsiveLayout()
  const { hostId } = useGlobalSearchParams<{ hostId?: string }>()
  const pathname = usePathname()
  const overlayRoute = isOverlayPageRoute(pathname)
  const [sidebarOpen, setSidebarOpen] = useState(true)
  // Keep the chosen width and clamp it per window, so a narrow pose (fold, rotation) never shrinks it for good.
  const [chosenSidebarWidth, setSidebarWidth] = useState(HOST_SIDEBAR_DEFAULT_WIDTH)
  const sidebarWidth = clampSidebarToWindow(chosenSidebarWidth, windowWidth)

  // Refs keep once-created PanResponder handlers reading current widths.
  const widthRef = useRef(sidebarWidth)
  widthRef.current = sidebarWidth
  const windowWidthRef = useRef(windowWidth)
  windowWidthRef.current = windowWidth
  const dragStartRef = useRef(sidebarWidth)

  useEffect(() => {
    let stale = false
    void loadHostSidebarWidth().then((saved) => {
      if (!stale) {
        setSidebarWidth(saved)
      }
    })
    return () => {
      stale = true
    }
  }, [])

  const hideSidebar = useCallback(() => setSidebarOpen(false), [])
  const revealSidebar = useCallback(() => setSidebarOpen(true), [])
  const [hostAreaServing, setHostAreaServing] = useState(false)
  const pageOwnsHostArea = usePageOwnsHostArea()
  // One owner: the page only with its init fact; natively all but a host route its page is serving.
  const sidebarDrawnHere =
    Platform.OS === 'web' ? pageOwnsHostArea : !(pathname === `/h/${hostId}` && hostAreaServing)
  const showSidebar = isWideLayout && !!hostId && sidebarDrawnHere
  const detailHasContent = !!hostId && pathname !== `/h/${hostId}`
  // Book posture: the sidebar takes the half before the fold and the detail the half after it, so
  // the terminal never runs across the crease.
  const foldSplit = useFoldSplit()
  const foldSidebarWidth =
    showSidebar &&
    foldSplit?.axis === 'vertical' &&
    foldSplit.start >= HOST_SIDEBAR_MIN_WIDTH &&
    foldSplit.size - foldSplit.end >= MIN_DETAIL_WIDTH
      ? foldSplit.start
      : null
  const foldGap = foldSidebarWidth === null || !foldSplit ? 0 : foldSplit.end - foldSplit.start
  const canCollapseSidebar = showSidebar && detailHasContent && foldSidebarWidth === null
  // Narrow, the list slides over the session. Page only: natively a session is a page, whose header cannot reach this layout.
  const overlayAvailable = !isWideLayout && pageOwnsHostArea && detailHasContent
  const [overlayRequested, setOverlayRequested] = useState(false)
  if (overlayRequested && !overlayAvailable) {
    setOverlayRequested(false)
  }
  const overlayOpen = overlayRequested && overlayAvailable
  // Drawn from opening until its close has played out.
  const [overlayShown, setOverlayShown] = useState(false)
  if (overlayOpen && !overlayShown) {
    setOverlayShown(true)
  } else if (!overlayAvailable && overlayShown) {
    setOverlayShown(false)
  }
  const sidebarVisible = (showSidebar && (sidebarOpen || foldSidebarWidth !== null)) || overlayShown
  // Keep mounted across Hide/Show, but wait until first shown so unfolding while collapsed stays cheap.
  const [sidebarMounted, setSidebarMounted] = useState(sidebarVisible)
  if (sidebarVisible && !sidebarMounted) {
    setSidebarMounted(true)
  } else if (!showSidebar && !overlayAvailable && sidebarMounted) {
    setSidebarMounted(false)
  }
  const routeShown = useRouteShown()
  const sidebarRef = useRef<HostInstance>(null)
  const detailRef = useRef<HostInstance>(null)

  useEffect(() => {
    setInert(sidebarRef.current, !sidebarVisible)
  }, [sidebarMounted, sidebarVisible])
  useEffect(() => {
    setInert(detailRef.current, overlayOpen)
  }, [overlayOpen])

  const openOverlay = useCallback(() => {
    // The keyboard belongs to the session being covered.
    Keyboard.dismiss()
    setOverlayRequested(true)
  }, [])
  const closeOverlay = useCallback(() => setOverlayRequested(false), [])
  const hideOverlay = useCallback(() => setOverlayShown(false), [])
  useBackClaim(
    overlayOpen
      ? () => {
          closeOverlay()
          return true
        }
      : null
  )

  // The overlay moves like the right drawer: one progress value, and a fade under Reduce Motion.
  const overlayProgress = useSharedValue(0)
  const overlayFade = useSharedValue(0)
  const reducedMotion = useReduceMotion()
  useEffect(() => {
    const motion = { progress: overlayProgress, fade: overlayFade, reducedMotion }
    if (overlayOpen) {
      showDrawer(motion)
    } else {
      hideDrawer(motion, hideOverlay)
    }
  }, [overlayOpen])
  const overlayWidth = hostSidebarOverlayWidth(windowWidth)
  // Always write both values so a wide sidebar never keeps an overlay's last offset.
  const overlayMotionStyle = useAnimatedStyle(() => {
    if (!overlayAvailable) {
      return { opacity: 1, transform: [] }
    }
    const travel = bottomDrawerTravel(overlayWidth, windowWidth)
    return {
      opacity: overlayFade.value,
      transform: [{ translateX: -bottomDrawerOffset(overlayProgress.value, travel) }]
    }
  }, [overlayAvailable, overlayFade, overlayProgress, overlayWidth, windowWidth])
  const scrimStyle = useAnimatedStyle(() => {
    const travel = bottomDrawerTravel(overlayWidth, windowWidth)
    return {
      opacity: overlayFade.value * bottomDrawerScrim(overlayProgress.value, travel, overlayWidth)
    }
  }, [overlayFade, overlayProgress, overlayWidth, windowWidth])

  // Base host detail is a placeholder; hiding its sidebar would leave nothing useful.
  useEffect(() => {
    if (showSidebar && !detailHasContent) {
      setSidebarOpen(true)
    }
  }, [detailHasContent, showSidebar])

  // Use an overlaid leaf drag handle: Android ScrollView/FlatList captures touches before a parent PanResponder.
  // Claim start/capture because nothing lies beneath the handle; keep it off the sidebar container.
  const resizer = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onStartShouldSetPanResponderCapture: () => true,
      onMoveShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponderCapture: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: () => {
        dragStartRef.current = widthRef.current
      },
      onPanResponderMove: (_evt, g) => {
        setSidebarWidth(clampSidebarToWindow(dragStartRef.current + g.dx, windowWidthRef.current))
      },
      onPanResponderRelease: () => {
        void saveHostSidebarWidth(widthRef.current)
      },
      onPanResponderTerminate: () => {
        void saveHostSidebarWidth(widthRef.current)
      }
    })
  ).current

  // Keep detail Stack at a stable tree position so fold/rotation cannot remount navigation.
  return (
    <HostProtocolGate hostId={hostId} transparentWhilePending={overlayRoute}>
      {/* One dictation per host document, outliving the session screen that started it. */}
      <MobileDictationHostProvider>
        <View style={[styles.row, overlayRoute && styles.transparent]}>
          {sidebarMounted ? (
            <Animated.View
              style={[
                { width: overlayAvailable ? overlayWidth : (foldSidebarWidth ?? sidebarWidth) },
                overlayAvailable && styles.sidebarOverlay,
                !sidebarVisible && styles.sidebarHidden,
                overlayMotionStyle
              ]}
            >
              <View
                ref={sidebarRef}
                pointerEvents={sidebarVisible ? 'auto' : 'none'}
                aria-hidden={!sidebarVisible || undefined}
                accessibilityElementsHidden={!sidebarVisible}
                importantForAccessibility={sidebarVisible ? 'auto' : 'no-hide-descendants'}
                style={styles.sidebar}
              >
                <RouteShownContext value={routeShown && sidebarVisible}>
                  <AgentSpinnerActiveContext value={sidebarVisible}>
                    <HostScreen
                      embedded
                      hostId={hostId}
                      hidden={!sidebarVisible}
                      onHideSidebar={
                        canCollapseSidebar ? hideSidebar : overlayOpen ? closeOverlay : undefined
                      }
                      onPick={overlayAvailable ? closeOverlay : undefined}
                    />
                  </AgentSpinnerActiveContext>
                </RouteShownContext>
                {/* Edge drag handle captures Android gestures above the list. */}
                {sidebarVisible && foldSidebarWidth === null && !overlayAvailable ? (
                  <View style={styles.resizeHandle} {...resizer.panHandlers} />
                ) : null}
              </View>
            </Animated.View>
          ) : null}
          {foldGap > 0 ? <View style={{ width: foldGap }} /> : null}
          <View
            ref={detailRef}
            aria-hidden={overlayOpen || undefined}
            accessibilityElementsHidden={overlayOpen}
            importantForAccessibility={overlayOpen ? 'no-hide-descendants' : 'auto'}
            style={styles.detail}
          >
            <HostAreaServingContext.Provider value={setHostAreaServing}>
              <HostSidebarRevealContext.Provider
                value={
                  showSidebar && !sidebarOpen && foldSidebarWidth === null
                    ? revealSidebar
                    : overlayAvailable
                      ? openOverlay
                      : null
                }
              >
                <HostStack animation={showSidebar ? 'none' : 'default'} />
              </HostSidebarRevealContext.Provider>
            </HostAreaServingContext.Provider>
          </View>
          {overlayShown ? (
            <Animated.View
              pointerEvents={overlayOpen ? 'auto' : 'none'}
              style={[styles.overlayScrim, scrimStyle]}
            >
              <Pressable
                style={StyleSheet.absoluteFill}
                accessibilityRole="button"
                accessibilityLabel={t('hostScreen.hostScreenHeader.hideSidebar', 'Hide sidebar')}
                onPress={closeOverlay}
              />
            </Animated.View>
          ) : null}
        </View>
        <MobileDictationPillLayer />
      </MobileDictationHostProvider>
    </HostProtocolGate>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  row: {
    flex: 1,
    flexDirection: 'row',
    backgroundColor: colors.bgBase
  },
  transparent: {
    backgroundColor: 'transparent'
  },
  sidebar: {
    flex: 1,
    borderRightWidth: 1,
    borderRightColor: colors.borderSubtle
  },
  sidebarOverlay: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: 0,
    zIndex: 2,
    backgroundColor: colors.bgBase
  },
  sidebarHidden: {
    display: 'none'
  },
  // Same dim as the right drawer's backdrop.
  overlayScrim: {
    ...StyleSheet.absoluteFill,
    zIndex: 1,
    backgroundColor: 'rgba(0,0,0,0.5)'
  },
  // Elevated edge strip must sit above list to own Android drags.
  resizeHandle: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    right: 0,
    width: RESIZE_EDGE_WIDTH,
    zIndex: 20,
    elevation: 20
  },
  detail: {
    flex: 1,
    minWidth: 0
  }
}))
