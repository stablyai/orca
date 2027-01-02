import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { View, PanResponder, Platform, type HostInstance } from 'react-native'
import { GestureHandlerRootView } from 'react-native-gesture-handler'
import { useGlobalSearchParams, usePathname } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { botCleanupWarning } from '../../src/bots/bot-cleanup-warning'
import { useAppActive } from '../../src/hooks/use-now'
import { useMobileTranslation } from '../../src/i18n/use-mobile-translation'
import { TransientToast, useTransientToast } from '../../src/components/feedback/TransientToast'
import { bottomSearchBarHeight } from '../../src/components/nav-bar/BottomSearchBar'
import { useMobileSessionKeyboardLift } from '../../src/terminal/session/input-controls/use-mobile-session-keyboard-lift'
import { themedStyleSheet, useThemedStyles } from '../../src/theme/themed-styles'
import { useResponsiveLayout } from '../../src/layout/responsive-layout'
import { StackSideArea, useStackSideInsets } from '../../src/layout/screen-side-area'
import { OutsideNavRail } from '../../src/layout/nav-rail-scope'
import { useFoldSplit } from '../../src/layout/use-fold-split'
import {
  HOST_SIDEBAR_DEFAULT_WIDTH,
  HOST_SIDEBAR_MAX_WIDTH,
  HOST_SIDEBAR_MIN_WIDTH,
  loadHostSidebarWidth,
  saveHostSidebarWidth
} from '../../src/storage/preferences'
import { HostProtocolGate } from '../../src/components/host-connection/HostProtocolGate'
import { OpensInOwnPage } from '../../src/components/host-connection/OpensInOwnPage'
import {
  HostProtocolCoveredContext,
  useHostProtocolGates
} from '../../src/components/host-connection/host-protocol-gates-context'
import { HostScreen } from '../../src/host-screen/HostScreen'
import { updateLastConnected } from '../../src/host-catalog/host-connection-history'
import { useOpenOverHome } from '../../src/navigation/open-beside'
import { HostStack } from '../../src/navigation/host-stack'
import { RouteShownContext, useRouteShown } from '../../src/navigation/route-shown'
import { AgentSpinnerActiveContext } from '../../src/agents/presentation/agent-spinner-visibility'
import {
  HostSidebarRevealContext,
  HostSidebarShownContext
} from '../../src/layout/host-sidebar-reveal'
import {
  HostAreaServingContext,
  HostListClearContext
} from '../../src/mobile-web-shell/host-gates/host-area-serving'
import { usePageOwnsHostArea } from '../../src/mobile-web-shell/routing/page-owns-host-area'
import { NEW_WORKSPACE_OVERLAY_PATH } from '../../src/new-workspace/new-workspace-overlay-route'
import { isOverlayPageRoute } from '../../src/new-workspace/overlay-page-route'
import { MobileDictationHostProvider } from '../../src/dictation/mobile-dictation-host'
import { ThreadPutAsideToast } from '../../src/agents/threads/ThreadPutAsideToast'
import { MobileDictationPillLayer } from '../../src/dictation/MobileDictationPill'
import {
  MobileAgentHostContext,
  mobileAgentHostKey
} from '../../src/agents/mobile-agent-host-context'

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

// The session unmounts on deletion and the workspace list can be embedded or web-hosted.
function BotCleanupWarning({ listShown }: { listShown: boolean }) {
  const { hostId } = useGlobalSearchParams<{ hostId?: string }>()
  const covered = useContext(HostProtocolCoveredContext)
  const ready = useAppActive() && listShown && !covered
  const { bottom } = useSafeAreaInsets()
  const keyboardLift = useMobileSessionKeyboardLift(bottom)
  const t = useMobileTranslation()
  const { message, showToast } = useTransientToast()
  const next = botCleanupWarning.useNext(hostId)
  useLayoutEffect(() => {
    // One line at a time; the next waits until this one has gone.
    if (ready && message === null && hostId && next && botCleanupWarning.take(hostId, next)) {
      showToast(
        next.kind === 'chats'
          ? next.message
          : t(
              'bots.google.cleanupUnconfirmed',
              'Bot deleted. Some Google setup details may still be saved on the host.'
            )
      )
    }
  }, [hostId, message, next, ready, showToast, t])
  return (
    <TransientToast
      message={message}
      bottomInset={bottomSearchBarHeight(bottom)}
      evenLines
      lift={keyboardLift}
    />
  )
}

// Native, since a phone's host screen runs in the page; an unreachable or blocked host never counts.
function HostConnectionRecorder({ hostId }: { hostId: string | undefined }) {
  const { statusReadable } = useHostProtocolGates()
  useEffect(() => {
    if (hostId && statusReadable) {
      void updateLastConnected(hostId)
    }
  }, [hostId, statusReadable])
  return null
}

// The launcher is see-through: the screens under it keep their route while it is on top.
function useRouteUnderLauncher(): { hostId: string | undefined; pathname: string } {
  const { hostId } = useGlobalSearchParams<{ hostId?: string }>()
  const pathname = usePathname()
  const [underHostId, setUnderHostId] = useState(hostId)
  const [underPathname, setUnderPathname] = useState(pathname)
  if (pathname === NEW_WORKSPACE_OVERLAY_PATH) {
    return { hostId: underHostId, pathname: underPathname }
  }
  if (underHostId !== hostId) {
    setUnderHostId(hostId)
  }
  if (underPathname !== pathname) {
    setUnderPathname(pathname)
  }
  return { hostId, pathname }
}

export default function HostGroupLayout() {
  const styles = useThemedStyles(stylesSheet)
  // Wide layout = tablet/foldable canvas (see responsive-layout-metrics).
  const { isWideLayout, width: windowWidth } = useResponsiveLayout()
  const { hostId, pathname } = useRouteUnderLauncher()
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

  const besideHome = useContext(HostSidebarShownContext)
  const openOverHome = useOpenOverHome()
  const hideSidebar = useCallback(() => setSidebarOpen(false), [])
  const revealSidebar = useCallback(() => setSidebarOpen(true), [])
  const [hostAreaServing, setHostAreaServing] = useState(false)
  const [pageListClear, setPageListClear] = useState(false)
  const [sidebarCovered, setSidebarCovered] = useState(false)
  const pageOwnsHostArea = usePageOwnsHostArea()
  const hostPath = `/h/${hostId}`
  // One owner: the page only with its init fact; natively all but a host route its page is serving.
  const sidebarDrawnHere =
    Platform.OS === 'web' ? pageOwnsHostArea : !(pathname === hostPath && hostAreaServing)
  // Beside Home, Home is the list.
  const showSidebar = isWideLayout && !!hostId && sidebarDrawnHere && !openOverHome
  const detailHasContent = !!hostId && pathname !== hostPath
  // Book posture: the sidebar takes the half before the fold and the detail the half after it, so
  // the terminal never runs across the crease.
  const foldSplit = useFoldSplit()
  const side = useStackSideInsets(showSidebar)
  const foldSidebarWidth =
    showSidebar &&
    foldSplit?.axis === 'vertical' &&
    foldSplit.start - side.left >= HOST_SIDEBAR_MIN_WIDTH &&
    foldSplit.size - side.right - foldSplit.end >= MIN_DETAIL_WIDTH
      ? foldSplit.start - side.left
      : null
  const foldGap = foldSidebarWidth === null || !foldSplit ? 0 : foldSplit.end - foldSplit.start
  const canCollapseSidebar = showSidebar && detailHasContent && foldSidebarWidth === null
  const sidebarVisible = showSidebar && (sidebarOpen || foldSidebarWidth !== null)
  // Keep mounted across Hide/Show, but wait until first shown so unfolding while collapsed stays cheap.
  const [sidebarMounted, setSidebarMounted] = useState(sidebarVisible)
  if (sidebarVisible && !sidebarMounted) {
    setSidebarMounted(true)
  } else if (!showSidebar && sidebarMounted) {
    setSidebarMounted(false)
  }
  const routeShown = useRouteShown()
  const listShown =
    routeShown &&
    !overlayRoute &&
    (sidebarVisible
      ? !sidebarCovered && (pathname === hostPath || pathname.startsWith(`${hostPath}/`))
      : pathname === hostPath && pageListClear)
  const sidebarRef = useRef<HostInstance>(null)

  useEffect(() => {
    const node: unknown = sidebarRef.current
    if (typeof HTMLElement !== 'undefined' && node instanceof HTMLElement) {
      node.inert = !sidebarVisible
    }
  }, [sidebarMounted, sidebarVisible])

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

  const agentHost = mobileAgentHostKey(hostId)
  // Keep detail Stack at a stable tree position so fold/rotation cannot remount navigation.
  return (
    <MobileAgentHostContext.Provider value={agentHost}>
      <HostProtocolGate
        hostId={hostId}
        transparentWhilePending={overlayRoute}
        blocked={openOverHome ? <OpensInOwnPage open={openOverHome} /> : undefined}
      >
        <HostConnectionRecorder hostId={hostId} />
        {/* One dictation per host document, outliving the session screen that started it. */}
        <StackSideArea panel={showSidebar}>
          <MobileDictationHostProvider>
            <View style={[styles.row, overlayRoute && styles.transparent]}>
              {sidebarMounted ? (
                <View
                  ref={sidebarRef}
                  pointerEvents={sidebarVisible ? 'auto' : 'none'}
                  aria-hidden={!sidebarVisible || undefined}
                  accessibilityElementsHidden={!sidebarVisible}
                  importantForAccessibility={sidebarVisible ? 'auto' : 'no-hide-descendants'}
                  style={[
                    styles.sidebar,
                    { width: foldSidebarWidth ?? sidebarWidth },
                    !sidebarVisible && styles.sidebarHidden
                  ]}
                >
                  <RouteShownContext value={routeShown && sidebarVisible}>
                    <AgentSpinnerActiveContext value={sidebarVisible}>
                      {/* Android ignores a GestureDetector that has no root above it. */}
                      <GestureHandlerRootView>
                        <OutsideNavRail>
                          <HostScreen
                            embedded
                            hostId={hostId}
                            hidden={!sidebarVisible}
                            onCovered={setSidebarCovered}
                            onHideSidebar={canCollapseSidebar ? hideSidebar : undefined}
                          />
                        </OutsideNavRail>
                      </GestureHandlerRootView>
                    </AgentSpinnerActiveContext>
                  </RouteShownContext>
                  {/* Edge drag handle captures Android gestures above the list. */}
                  {sidebarVisible && foldSidebarWidth === null ? (
                    <View style={styles.resizeHandle} {...resizer.panHandlers} />
                  ) : null}
                </View>
              ) : null}
              {foldGap > 0 ? <View style={{ width: foldGap }} /> : null}
              <View style={styles.detail}>
                <HostAreaServingContext.Provider value={setHostAreaServing}>
                  <HostListClearContext value={setPageListClear}>
                    <HostSidebarRevealContext.Provider
                      value={
                        showSidebar && !sidebarOpen && foldSidebarWidth === null
                          ? revealSidebar
                          : null
                      }
                    >
                      <HostSidebarShownContext value={sidebarVisible || besideHome}>
                        <HostStack animation={showSidebar ? 'none' : 'default'} />
                      </HostSidebarShownContext>
                    </HostSidebarRevealContext.Provider>
                  </HostListClearContext>
                </HostAreaServingContext.Provider>
              </View>
            </View>
            {Platform.OS !== 'web' && <BotCleanupWarning key={hostId} listShown={listShown} />}
            <MobileDictationPillLayer />
            <ThreadPutAsideToast />
          </MobileDictationHostProvider>
        </StackSideArea>
      </HostProtocolGate>
    </MobileAgentHostContext.Provider>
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
    borderRightWidth: 1,
    borderRightColor: colors.borderSubtle
  },
  sidebarHidden: {
    display: 'none'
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
