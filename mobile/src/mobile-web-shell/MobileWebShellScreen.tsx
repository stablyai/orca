import { useCallback, useEffect, useLayoutEffect, useRef, type ReactNode } from 'react'
import { Alert, Linking, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useFocusEffect, useNavigation, useNavigationContainerRef, useRouter } from 'expo-router'
import { OrcaMobileWebShellView } from '../../modules/orca-mobile-web-shell/src/index'
import { parseMobileWebShellLoadState } from '../../modules/orca-mobile-web-shell/src/load-state'
import { HostRouteNoticeBanner } from '../components/host-connection/HostRouteNoticeBanner'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useMobileTranslation, useMobileUiLocale } from '../i18n/use-mobile-translation'
import { botLinkUpdateNeededLine } from '../bots/links/bot-link-copy'
import { botLinkDisplayName } from '../bots/links/bot-link-notice'
import { getUiIntlLocale } from '../i18n/ui-intl-locale'
import { reportPageRouteRefusal } from './routing/page-route-refusal'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import type { BridgeInitRoute } from './bridge/protocol/bridge-init-route'
import type { BridgeClearableRouteParam } from './bridge/page-lifecycle/bridge-route-update'
import type { MobileWebShellUpdateNotice } from './session/mobile-web-shell-session-contract'
import { useMobileWebShellDroppedFrames } from './diagnostics/mobile-web-shell-dev-facts'
import { ShellDevFacts } from './presentation/ShellDevFacts'
import { cancelledShellNavigationTarget } from './routing/cancelled-navigation-target'
import { notePageTap } from './routing/note-page-tap'
import { playPageHaptic } from './native-capabilities/page-haptics'
import { useMobileWebShellBridge } from './page-document/use-mobile-web-shell-bridge'
import type { MobileWebShellRuntime } from './session/mobile-web-shell-runtime'
import { useKeyboardOcclusion } from '../platform/keyboard/keyboard-occlusion'
import { usePublishKeyboardInset } from './page-geometry/use-publish-keyboard-inset'
import { useNativeDeviceVerbs } from '../platform/use-native-device-verbs'
import { useNativeHostFileVerbs } from '../platform/host-file-handoff/use-native-host-file-verbs'
import { useSupportedVideoSave } from '../platform/file-sharing/native-file-share'
import { useNativeImageActions } from '../platform/image-actions/native-image-actions'
import { processDeviceStore } from '../device-store/device-store'
import { serveDeviceStoreVerb } from './native-capabilities/device-store-verb-server'
import { keepPairConfirmServerName } from '../pairing/pair-confirm-server-name'
import { BRIDGE_STORE_VERB } from './bridge/native-capabilities/bridge-store-verb'
import { BRIDGE_BACK_SWIPE_PROGRESS_GRANT } from './bridge/native-capabilities/bridge-back-swipe'
import { useShellPageBack } from './routing/use-shell-page-back'
import { useShellConnectorReturnOwner } from './session/shell-connector-returns'
import { useShellStackPop } from './routing/use-shell-stack-pop'
import { usePageLocationOnFold } from './page-geometry/page-location-on-fold'
import { usePageOpenTarget } from './routing/page-open-target'
import { useMobileWebShellSession } from './session/use-mobile-web-shell-session'
import { useShellBanner } from './session/use-shell-update-check'
import { useShellPageStorageRefresh } from './page-storage/use-shell-page-storage-refresh'
import { usePageHostSnapshot } from './host-gates/use-page-host-snapshot'
import { useReportedHostAreaServing } from './host-gates/host-area-serving'
import { isHostRouteOf } from './routing/page-route-policy'
import {
  recordShellPageFault,
  useOfferPageCrashOnFailure
} from './diagnostics/shell-page-fault-record'
import { usePeerBoundPageRoute } from './routing/use-peer-bound-page-route'
import { SideSafeArea } from '../layout/side-safe-area'
import { isStandaloneSessionHref } from '../navigation/host-stack-navigation'
import { repeatsLastPush } from '../navigation/repeated-push'
import { homeTabOfHref } from '../navigation/home-tab-href'
import { askHomeTab } from '../navigation/home-tab-request'
import { nativeSessionReturn, nativeStackReturn } from './routing/native-stack-return'
import { newWorkspaceOverlayHref } from '../new-workspace/new-workspace-overlay-route'
import { overlayPageRouteHostId } from '../new-workspace/overlay-page-route'
import { useResponsiveLayout } from '../layout/responsive-layout'
import {
  isBridgeHostFileVerb,
  storageReadParamsSchema,
  type BridgeNativeVerb
} from './bridge/native-capabilities/bridge-native-verbs'
import { ShellPageCover, shellOpeningLabel } from './presentation/ShellWaitingFrame'
import type { BridgeNavigateBackOutcome } from './host-bridge/bridge-host-contract'
import { ShellStateScreen } from './presentation/ShellStateScreen'
import {
  useReportedShellOverlayLoad,
  type ShellOverlayLoad
} from './presentation/shell-overlay-load'
import {
  pageSafeAreaInsets,
  usePublishedSafeAreaInsets
} from './page-geometry/page-safe-area-insets'
import { usePageFoldDivision, usePublishedFoldDivision } from './page-geometry/page-fold-division'
import { usePageFontScale } from './page-geometry/page-font-scale'
import { usePublishedShellKeyRail, useShellKeyRail } from './terminal-controls/use-shell-key-rail'
import { hostProfileUnreadableLine, pageFaultSummary } from './diagnostics/shell-lifecycle-log'
import { recordShellLifecycleLine } from './diagnostics/shell-lifecycle-line-recorder'

// Do not promise a retry: the shell schedules no second update attempt.
const UPDATE_NOTICE_MESSAGE: Record<MobileWebShellUpdateNotice, string> = {
  'update-failed':
    "Couldn't download the latest app from this host. Showing the last version that worked."
}

type MobileWebShellScreenProps = {
  hostId: string
  // Overlay callers draw waiting/exits; stay transparent until the page paints its drawer.
  onOverlayLoad?: (load: ShellOverlayLoad) => void
  // The served document lives at / and cannot derive the native screen’s route.
  route: BridgeInitRoute
  appNamesRoute?: boolean
  // The caller compares the consumed one-shot value before clearing it; a newer tap may already have replaced it.
  onRouteParamClear?: (param: BridgeClearableRouteParam, value: string) => void
  // Where the page has navigated inside its own document; without it the location is only held for a fold.
  onPageLocation?: (href: string) => void
  runtime?: MobileWebShellRuntime
  // Floats over the page while it has nothing of its own open.
  floating?: ReactNode
  // A native line above the page for what the page itself may be too old to say.
  notice?: string
}

// Key the native view by session id so reducer-requested remounts rebuild the WebView and reinstall every fence; the view has no independent reload.
export function MobileWebShellScreen({
  hostId,
  route,
  appNamesRoute,
  onRouteParamClear,
  onPageLocation,
  onOverlayLoad,
  runtime,
  floating,
  notice
}: MobileWebShellScreenProps) {
  const styles = useThemedStyles(stylesSheet)
  const colorScheme = useMobileColorScheme()
  const t = useMobileTranslation()
  const fontScale = usePageFontScale()
  const uiLocale = useMobileUiLocale()
  const insets = useSafeAreaInsets()
  const overlay = onOverlayLoad !== undefined
  const router = useRouter()
  const navigation = useNavigation()
  const navigationContainer = useNavigationContainerRef()
  const popShellStack = useShellStackPop()
  const { isWideLayout } = useResponsiveLayout()
  const { droppedBinaryFrames, reportDroppedBinaryFrames } = useMobileWebShellDroppedFrames()
  const {
    state,
    downloadProgress,
    pageRoutes,
    pageRouteGrants,
    routeGrants,
    noticeSlot,
    retry,
    reportShellFailure,
    reportRouteUnsupported,
    reportDocumentStarted,
    reportDocumentLoaded,
    reportPageReady,
    reportPagePainted,
    reportPageBackClaim,
    reportSwapSafe,
    pageReady,
    pageFrame,
    backClaimed,
    ownsHostArea,
    hostStatus
  } = useMobileWebShellSession({
    hostId,
    routePathname: route.pathname,
    wide: isWideLayout,
    appNamesRoute,
    runtime
  })
  // Full screen from the download on, as on a phone; while checking, nobody knows the page owns it.
  useReportedHostAreaServing(ownsHostArea && state.kind !== 'checking')
  // One slot for the failed-update and route notices; the banner and the page's top inset read the same value.
  const [banner, dismissBanner] = useShellBanner(noticeSlot, UPDATE_NOTICE_MESSAGE, notice)
  const noticeShown = banner !== null
  // Edge-to-edge disables adjustResize and zeroes WebView IME insets, so visualViewport never shrinks; publish native keyboard height to the page.
  const keyboardInset = Math.max(0, useKeyboardOcclusion())
  const pageFold = usePageFoldDivision(routeGrants)
  const pageInsets = pageSafeAreaInsets({
    insets: pageFold.safeAreaInsets,
    topCovered: noticeShown
  })
  const readySessionId = state.kind === 'ready' ? state.sessionId : null
  const keyRail = useShellKeyRail({ sessionId: readySessionId, overlay, routeGrants })
  const connectorReturn = useShellConnectorReturnOwner(!overlay, readySessionId)
  const {
    snapshot,
    unreadable,
    retry: retryHostSnapshot,
    readStorage,
    refreshStorage,
    writeStorage,
    readWorkspaceKey
  } = usePageHostSnapshot(hostId, route.pathname, ownsHostArea)
  // Create the media registry before the bridge; staged files belong to this page session.
  const serveDeviceVerb = useNativeDeviceVerbs(
    readySessionId,
    hostId,
    routeGrants.includes('native.media.skipped')
  )
  const serveHostFile = useNativeHostFileVerbs(hostId, readySessionId)
  const serveImageAction = useNativeImageActions(readySessionId)
  // Read the shell's storage for this host.
  const serveNativeVerb = (verb: BridgeNativeVerb, params: unknown): Promise<unknown> =>
    verb === 'native.storage.read'
      ? readWorkspaceKey(storageReadParamsSchema.parse(params).key).then((value) => ({ value }))
      : isBridgeHostFileVerb(verb)
        ? serveHostFile(verb, params)
        : verb === 'native.image.act'
          ? serveImageAction(params)
          : verb === BRIDGE_STORE_VERB
            ? serveDeviceStoreVerb(processDeviceStore(), hostId, params)
            : serveDeviceVerb(verb, params)
  // Both externalLink and cancelled navigation use this filtered opener. Report device-handler failure without throwing from a native frame callback; neither path has a reply.
  const openUrlForPage = (url: string) => {
    void Linking.openURL(url).catch((error: unknown) => {
      console.warn('[web-shell] could not open a URL for the page', { url, error })
    })
  }

  // Push so Back reveals the mounted page without downloading or handshaking again, unless the page replaced itself.
  const openPageRoute = (asked: string, replace = false) => {
    const homeTab = homeTabOfHref(asked)
    if (homeTab !== null) {
      askHomeTab(homeTab)
    }
    const href = homeTab === null ? asked : '/'
    if (overlay) {
      return void router.replace(href)
    }
    // Always create a return point above the chat, even if an earlier search is deeper in the stack.
    if (href === '/?search=1') {
      return void router.push(href)
    }
    const launcherHostId = overlayPageRouteHostId(href)
    if (launcherHostId !== null) {
      // Unlike a screen already on the stack, below, a second launcher would open over the first.
      if (!repeatsLastPush(href)) {
        router.push(newWorkspaceOverlayHref([launcherHostId], { overHost: true }))
      }
      return
    }
    // Return to an existing screen rather than pushing a duplicate over the live one.
    const rootState = navigationContainer.getRootState()
    // A pane request goes to the session's existing entry, whose spent paneKey no longer equals the href's.
    const session = rootState ? nativeSessionReturn(rootState, href) : null
    if (session) {
      const { target, source, count, routeKey, params } = session
      if (count > 0) {
        navigation.dispatch({ type: 'POP', payload: { count }, target, source })
      }
      navigation.dispatch({
        type: 'SET_PARAMS',
        target,
        source: routeKey,
        payload: { params }
      })
      return
    }
    const onStack = rootState ? nativeStackReturn(rootState, href) : null
    if (onStack === 'current') {
      return
    }
    if (onStack) {
      navigation.dispatch({
        type: 'POP',
        payload: { count: onStack.count },
        target: onStack.target,
        source: onStack.source
      })
      return
    }
    // Host exits preserve notice params and replace cold deep links at either width.
    if (isHostRouteOf(href, hostId)) {
      router.dismissTo(href)
      return
    }
    // A standalone session takes the host list's place, so Back leaves the host.
    return void (replace || isStandaloneSessionHref(href)
      ? router.replace(href)
      : router.push(href))
  }
  // A cold link or a first pairing can leave this screen with nothing beneath it.
  const backOrHome = (): BridgeNavigateBackOutcome => {
    const outcome = popShellStack()
    if (outcome !== 'nothing-to-pop') {
      return outcome
    }
    openPageRoute('/', true)
    return 'popped'
  }
  useOfferPageCrashOnFailure(state)
  const openTarget = usePageOpenTarget({
    route,
    sessionId: readySessionId,
    pageVersion: state.kind === 'ready' ? (state.compat.pageVersion ?? 0) : null,
    isFocused: () => navigation.isFocused(),
    openNatively: openPageRoute,
    onRouteParamClear
  })
  const pageRoute = usePeerBoundPageRoute(openTarget.pageRoute, hostId)
  const holdPageLocation = usePageLocationOnFold(
    isWideLayout,
    () => navigation.isFocused(),
    openPageRoute
  )

  const searchOrigin = useRef<string | null>(null)
  const bridge = useMobileWebShellBridge({
    hostId,
    hostStatus,
    route: pageRoute,
    safeAreaInsets: pageInsets,
    keyboardInset,
    pageGeometry: pageFold.geometry,
    foldDivision: pageFold.division,
    terminalKeyRail: keyRail.keys,
    colorScheme,
    fontScale,
    uiLocale,
    pageRoutes,
    ...useSupportedVideoSave({ routeGrants, pageRouteGrants }),
    ownsHostArea,
    session: state,
    sessionEstablished: pageReady,
    snapshot,
    readStorage,
    onStorageWrite: writeStorage,
    // Remount the same bytes once, then fail visibly.
    // Never throw from the page error boundary/native frame callback.
    onPageFault: (error, stacks) => {
      recordShellPageFault(hostId, error, stacks, state, pageRoutes, pageRoute.pathname)
      if (!stacks.contained) {
        openTarget.pageLost(false)
        reportShellFailure('page-fault', false, pageFaultSummary(error))
      }
    },
    // init already sees app writes in the map; refresh from persisted storage afterward on every ready, including document reloads.
    onPageReady: () => {
      reportPageReady()
      void refreshStorage()
    },
    // Keep the cover until the page reports its own first frame.
    onPagePainted: reportPagePainted,
    onPageBackClaim: reportPageBackClaim,
    // A caller that tracks the location takes it; pages from #34484 desktops report it only for a fold to reopen.
    onPageLocation: (href, trail) => {
      const place = openTarget.recordLocation(href, trail)
      return onPageLocation ? onPageLocation(href) : holdPageLocation(place, ownsHostArea)
    },
    // A newer build swaps in only on a resume where the page has nothing to lose (no draft, upload or open sheet).
    onPageSwapSafe: reportSwapSafe,
    onTerminalKeyRailClaim: keyRail.reportClaim,
    onConnectorReturnClaim: connectorReturn.reportClaim,
    onRouteParamClear: openTarget.onRouteParamClear,
    onRouteRefused: (issue) => {
      console.warn('[web-shell] refused to open this screen', issue)
      reportPageRouteRefusal(issue, {
        route: pageRoute,
        clear: openTarget.onRouteParamClear,
        updateNeeded: () => {
          const hostName = botLinkDisplayName(snapshot?.host.name)
          Alert.alert(
            t('bots.link.openFailed', 'Couldn’t open this link'),
            botLinkUpdateNeededLine(t, hostName === undefined ? [] : [hostName], getUiIntlLocale())
          )
        },
        routeUnsupported: reportRouteUnsupported,
        documentFailed: (detail) => reportShellFailure('document-load-failed', false, detail)
      })
    },
    onNavigate: (href, replace) => {
      notePageTap()
      searchOrigin.current = href === '/?search=1' && navigation.isFocused() ? readySessionId : null
      openPageRoute(keepPairConfirmServerName(href), replace)
    },
    serveNativeVerb,
    onExternalLink: openUrlForPage,
    // Reuse the app’s platform haptics mapping; device failures are already swallowed there.
    onHaptic: playPageHaptic,
    // The page has one history entry; only the native stack can handle Back.
    // A page under another screen may still be finishing something; only the one in front goes back.
    onNavigateBack: () => (navigation.isFocused() ? backOrHome() : 'nothing-to-pop'),
    // The stream survives dropped frames; keep a count because diagnostics print only once per host.
    onBinaryFramesDropped: reportDroppedBinaryFrames
  })
  const restoreSearchFocus = bridge.restoreSearchFocus
  useFocusEffect(
    useCallback(() => {
      const origin = searchOrigin.current
      searchOrigin.current = null
      if (!origin || origin !== readySessionId) {
        return
      }
      const frame = requestAnimationFrame(() => {
        if (navigation.isFocused()) {
          restoreSearchFocus()
        }
      })
      return () => cancelAnimationFrame(frame)
    }, [navigation, readySessionId, restoreSearchFocus])
  )

  // paneKey changes keep the session mounted; the host deduplicates routes and preserves in-flight frames.
  useShellPageStorageRefresh(refreshStorage, bridge.publishStorage)
  useEffect(() => bridge.publishRoute(pageRoute), [bridge.publishRoute, pageRoute])

  usePublishedSafeAreaInsets(bridge.publishSafeAreaInsets, pageInsets)
  usePublishKeyboardInset(bridge.publishKeyboardInset)
  usePublishedFoldDivision(bridge.publishFoldDivision, pageFold.division)
  usePublishedShellKeyRail(keyRail.keys, bridge, keyRail.inputOwner, keyRail.toolbar)

  // Use navigation screen options to disable this stack entry’s gesture; the router has no such option.
  useShellPageBack({
    claimed: backClaimed,
    isFocused: () => navigation.isFocused(),
    sendBack: bridge.sendBack,
    setOptions: navigation.setOptions,
    parent: navigation.getParent()
  })
  useLayoutEffect(
    () => connectorReturn.bindSend(bridge.sendConnectorReturn),
    [connectorReturn, bridge.sendConnectorReturn]
  )
  useReportedShellOverlayLoad(onOverlayLoad, state, pageFrame, downloadProgress)

  // Profile failures preserve verified bundle bytes and retry the device store.
  useEffect(() => {
    if (unreadable) {
      console.warn('[web-shell] this host could not be read from the app store')
      reportShellFailure('host-profile-unreadable')
    }
  }, [reportShellFailure, unreadable])
  useEffect(() => {
    if (unreadable) {
      recordShellLifecycleLine(hostId, hostProfileUnreadableLine())
    }
  }, [hostId, unreadable])

  const openingLabel = shellOpeningLabel(route, t)
  if (overlay && state.kind !== 'ready') {
    return null
  }
  if (state.kind !== 'ready') {
    return (
      <SideSafeArea>
        <ShellStateScreen
          openingLabel={openingLabel}
          hostId={hostId}
          state={state}
          onRetry={() => {
            if (unreadable) {
              retryHostSnapshot()
            }
            retry()
          }}
          onDiagnostics={() => router.push({ pathname: '/connection-log', params: { hostId } })}
          onBackToHosts={backOrHome}
          downloadProgress={downloadProgress}
          host={snapshot?.host ?? null}
        />
      </SideSafeArea>
    )
  }
  return (
    <View
      ref={pageFold.rootRef}
      onLayout={pageFold.onRootLayout}
      style={[
        styles.shellRoot,
        // The page pads system bars from init insets; a visible banner owns the status-bar strip.
        { paddingTop: noticeShown ? insets.top : 0 },
        overlay && { backgroundColor: 'transparent' }
      ]}
      testID="mobile-web-shell-ready"
    >
      {/* Keep the notice above the working page so dismissal leaves its document intact. */}
      {banner && <HostRouteNoticeBanner {...banner} onDismiss={dismissBanner} />}
      <OrcaMobileWebShellView
        key={state.sessionId}
        ref={bridge.viewRef}
        // Overlays cannot cover the screen beneath; hide their opaque WebView until first paint.
        style={[styles.shellView, overlay && pageFrame !== 'painted' && styles.unpaintedOverlay]}
        onLayout={pageFold.onShellLayout}
        generationDirectory={state.generationDirectory}
        sessionId={state.sessionId}
        bridgeEnabled={bridge.bridgeEnabled}
        {...bridge.viewProps}
        backEdgeSwipe={backClaimed}
        onBackEdgeSwipe={bridge.sendBack}
        backSwipeProgress={routeGrants.includes(BRIDGE_BACK_SWIPE_PROGRESS_GRANT)}
        onExternalNavigation={(event) => {
          // Drop schemes outside the three allowed ones; shell-document URLs are already refused before this callback.
          const target = cancelledShellNavigationTarget(event.nativeEvent.url)
          if (target !== null) {
            openUrlForPage(target)
          }
        }}
        onLoadState={(event) => {
          const parsed = parseMobileWebShellLoadState(event.nativeEvent)
          if (parsed?.state === 'failed') {
            openTarget.pageLost(parsed.offScreen === true)
            reportShellFailure(parsed.reason, parsed.reclaimed === true)
          } else if (parsed?.state === 'ready') {
            // Load completion proves only response commit; start waiting for the page’s own first paint here.
            reportDocumentLoaded()
          } else if (parsed?.state === 'loading') {
            // Cover on load start: the old document remains visible until the new one paints, before ready arrives.
            reportDocumentStarted()
          }
        }}
      />
      {overlay ? null : <ShellPageCover label={openingLabel} visible={pageFrame === 'unpainted'} />}
      {/* A wide window's sidebar, when it is drawn here, has its own. */}
      {pageFrame === 'painted' && !backClaimed && (!isWideLayout || ownsHostArea) ? floating : null}
      <ShellDevFacts state={state} droppedBinaryFrames={droppedBinaryFrames} />
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  shellRoot: { flex: 1, backgroundColor: colors.bgBase },
  shellView: { flex: 1 },
  unpaintedOverlay: { opacity: 0 }
}))
