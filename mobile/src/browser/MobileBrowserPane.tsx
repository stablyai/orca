/* oxlint-disable react-doctor/no-adjust-state-on-prop-change -- Why: mobile browser state mirrors a remote desktop screencast session and CDP dialogs, which are external systems that cannot be derived during render. */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { AppState, useWindowDimensions } from 'react-native'

const isMobileBrowserAppActive = (): boolean => AppState.currentState === 'active'
import { getResponsiveLayoutMetrics } from '../layout/responsive-layout-metrics'
import type { MobileBrowserTab } from '../session/tabs/mobile-session-tabs'
import { translate } from '../i18n/mobile-i18n'
import type { ConnectionState } from '../transport/connection/connection-state'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { BrowserScreencastFrameMetadata } from './screencast/browser-screencast-protocol'
import {
  shouldSizeDesktopBrowserToPane,
  type MobileBrowserViewMode
} from './screencast/browser-screencast-request-parameters'
import { useSettledBrowserViewport } from './screencast/use-settled-browser-screencast-request'
import {
  saveMobileBrowserViewMode,
  useMobileBrowserViewMode
} from './pane-view/mobile-browser-view-mode-state'
import type {
  BrowserTouchLayout,
  BrowserZoomState
} from './page-interaction/browser-touch-geometry'
import {
  makeBrowserFrameCacheKey,
  peekCachedBrowserFrame
} from './screencast/mobile-browser-frame-state'
import { displayBrowserUrl, normalizeBrowserUrl } from './pane-view/browser-url'
import {
  useBrowserResumeHandoff,
  type BrowserResumeHandoff
} from './pane-view/use-browser-resume-handoff'
import { useMobileBrowserCertificateProceed } from './certificate/mobile-browser-certificate-proceed'
import type { BrowserDialogState } from './screencast/mobile-browser-stream-events'
import {
  browserGoBack,
  browserGoForward,
  browserNavigate,
  browserReload,
  browserStop
} from './page-interaction/mobile-browser-command-operations'
import { resolveMobileBrowserAddressSync } from './pane-view/mobile-browser-address-sync'
import type { MobileBrowserStreamedDrawing } from './mobile-browser-drawing-menu'
import { MobileBrowserPaneView } from './pane-view/MobileBrowserPaneView'
import { useMobileBrowserInteractions } from './page-interaction/use-mobile-browser-interactions'
import type { BrowserPageCommandSend } from './page-interaction/use-mobile-browser-request'
import { useMobileBrowserStream } from './screencast/use-mobile-browser-stream'
import { useMobileBrowserPagePrompts } from './page-interaction/use-mobile-browser-page-prompts'
import { useBrowserBinaryScreencastGrant } from './screencast/use-browser-binary-screencast-grant'
import type { MobileBrowserHostSupport } from './mobile-browser-host-support'
import { useRouteRelaysCapability } from '../worktree/execution-hosts/workspace-server-context'
import {
  BROWSER_MOBILE_STOP_RUNTIME_CAPABILITY,
  BROWSER_PAGE_PROMPTS_RUNTIME_CAPABILITY
} from '#shared/browser/runtime/browser-runtime-capabilities'

type MobileBrowserPaneProps = {
  client: RpcClient | null
  connState: ConnectionState
  /** connState with short drops hidden, for what the controls show. */
  presentedConnState: ConnectionState
  /** The computer the page runs on, when it is known. */
  hostName: string | null
  worktreeId: string
  tab: MobileBrowserTab
  screencastSupported: boolean | null
  hostSupport: MobileBrowserHostSupport
  keyboardLift: number
  bottomInset: number
  onToast: (message: string, durationMs?: number) => void
  bare?: boolean
  pageOverlay?: ReactNode
  // Offered when this phone can draw the page itself instead of streaming it.
  drawing?: MobileBrowserStreamedDrawing
  // The page the user left the phone-drawn tab on; the host page goes there before it streams.
  resumeHandoff?: BrowserResumeHandoff
  onResumed?: (handoff: BrowserResumeHandoff) => void
}

const DEFAULT_ZOOM: BrowserZoomState = { scale: 1, offsetX: 0, offsetY: 0 }

export function MobileBrowserPane({
  client,
  connState,
  presentedConnState,
  hostName,
  worktreeId,
  tab,
  screencastSupported,
  hostSupport,
  keyboardLift,
  bottomInset,
  onToast,
  bare,
  pageOverlay,
  drawing,
  resumeHandoff,
  onResumed
}: MobileBrowserPaneProps) {
  const windowDimensions = useWindowDimensions()
  const isTabletWindow = getResponsiveLayoutMetrics(
    windowDimensions.width,
    windowDimensions.height
  ).isTabletLayout
  const [layout, setLayout] = useState<BrowserTouchLayout | null>(null)
  const settledViewport = useSettledBrowserViewport(layout, windowDimensions)
  const prefersDesktopPane = settledViewport.layout
    ? shouldSizeDesktopBrowserToPane(settledViewport.layout, settledViewport.windowSize)
    : isTabletWindow
  const browserViewMode = useMobileBrowserViewMode(
    worktreeId,
    tab.browserPageId,
    tab.url,
    prefersDesktopPane
  )
  const cacheKey = makeBrowserFrameCacheKey(worktreeId, tab.browserPageId, browserViewMode)
  const cachedInitialFrame = peekCachedBrowserFrame(cacheKey)
  const [addressValue, setAddressValue] = useState(displayBrowserUrl(tab.url))
  const [addressFocused, setAddressFocused] = useState(false)
  const [addressSyncState, setAddressSyncState] = useState({
    focused: false,
    url: tab.url
  })
  const [frameMetadata, setFrameMetadata] = useState<BrowserScreencastFrameMetadata | null>(
    cachedInitialFrame?.metadata ?? null
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [dialog, setDialog] = useState<BrowserDialogState | null>(null)
  const pagePrompts = useMobileBrowserPagePrompts({ client, onToast })
  const relaysPagePrompts = useRouteRelaysCapability(BROWSER_PAGE_PROMPTS_RUNTIME_CAPABILITY)
  const [zoom, setZoom] = useState<BrowserZoomState>(DEFAULT_ZOOM)
  // Why: a new id per return, so a leave and return that React batches into one render still restart the stream.
  const [foregroundVisit, setForegroundVisit] = useState<number | null>(
    AppState.currentState === 'active' ? 0 : null
  )
  const foregroundVisitCountRef = useRef(0)
  const streamGenerationRef = useRef(0)
  const layoutRef = useRef<BrowserTouchLayout | null>(null)
  const frameMetadataRef = useRef<BrowserScreencastFrameMetadata | null>(
    cachedInitialFrame?.metadata ?? null
  )
  const busyRef = useRef(false)
  const addressFocusedRef = useRef(false)
  const pageCoveredRef = useRef(false)
  const lastStreamCacheKeyRef = useRef<string | null>(cacheKey)
  const zoomRef = useRef<BrowserZoomState>(DEFAULT_ZOOM)
  const lastZoomResetUrlRef = useRef(tab.url || 'about:blank')
  const cancelGestureRef = useRef<(options?: { suppressUntilRelease?: boolean }) => void>(() => {})

  const resetBrowserZoomState = useCallback(() => {
    cancelGestureRef.current()
    zoomRef.current = DEFAULT_ZOOM
    setZoom(DEFAULT_ZOOM)
  }, [])

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (nextState) => {
      if (nextState !== 'active') {
        cancelGestureRef.current()
        // Keep last cached frame across brief backgrounding so app resume paints immediately while the stream reconnects.
        setForegroundVisit(null)
        return
      }
      foregroundVisitCountRef.current += 1
      setForegroundVisit(foregroundVisitCountRef.current)
    })
    return () => {
      subscription.remove()
    }
  }, [worktreeId])

  const addressSync = resolveMobileBrowserAddressSync(addressSyncState, {
    focused: addressFocused,
    url: tab.url
  })
  if (addressSync.nextState !== addressSyncState) {
    setAddressSyncState(addressSync.nextState)
    if (addressSync.shouldSyncValue) {
      // Preserve stream/goto updates without stale post-blur paint when tab URL is authoritative.
      setAddressValue(displayBrowserUrl(tab.url))
    }
  }

  useLayoutEffect(() => {
    // Publish committed gesture/stream refs before passive effects without leaking uncommitted render values.
    frameMetadataRef.current = frameMetadata
    layoutRef.current = layout
    addressFocusedRef.current = addressFocused
    const pageCovered = dialog !== null || pagePrompts.prompt !== null
    // A touch already down when a card opens must not land its tap or long-press right-click under it.
    if (pageCovered && !pageCoveredRef.current) {
      cancelGestureRef.current({ suppressUntilRelease: true })
    }
    pageCoveredRef.current = pageCovered
    zoomRef.current = zoom
  }, [addressFocused, dialog, frameMetadata, layout, pagePrompts.prompt, zoom])

  useEffect(() => {
    lastZoomResetUrlRef.current = tab.url || 'about:blank'
    resetBrowserZoomState()
  }, [browserViewMode, resetBrowserZoomState, tab.browserPageId, tab.url])

  const binaryScreencastGranted = useBrowserBinaryScreencastGrant()

  const {
    frameGeometry,
    frameLayers,
    pageParams,
    reconnectStream,
    refusesInput,
    renderedFrameSource,
    sendBrowserRequest,
    streamStopped
  } = useMobileBrowserStream({
    addressFocusedRef,
    binaryScreencastGranted,
    // A desktop relaying to a server must also forward the answers.
    pagePromptsSupported: hostSupport.pagePrompts && relaysPagePrompts,
    handlePageEvent: pagePrompts.handlePageEvent,
    clearPagePrompt: pagePrompts.clearPrompt,
    browserViewMode,
    busyRef,
    cacheKey,
    client,
    connected: connState === 'connected',
    frameMetadata,
    frameMetadataRef,
    foregroundVisit,
    hostName,
    onToast,
    initialFrameUri: cachedInitialFrame?.uri ?? null,
    lastStreamCacheKeyRef,
    lastZoomResetUrlRef,
    layout,
    settledViewport,
    resetBrowserZoomState,
    screencastSupported,
    setAddressValue,
    setBusy,
    setDialog,
    setError,
    setFrameMetadata,
    setZoom,
    streamGenerationRef,
    tab,
    worktreeId,
    zoomRef
  })

  // Navigations resolve confirmed only once the host confirms them; its reply can be empty even then.
  const navigateHost = useCallback(
    async (url: string) => {
      cancelGestureRef.current()
      let confirmed = false
      const settled = await sendBrowserRequest(
        async (rpc, page, options) => {
          const reply = browserNavigate.interpret(
            await browserNavigate.request(rpc, { ...page, url }, options)
          )
          confirmed = true
          return reply
        },
        { showBusy: true, timeoutMs: 30_000 }
      )
      return { confirmed, settled }
    },
    [sendBrowserRequest]
  )
  const navigateTo = useCallback(
    async (url: string): Promise<boolean> => {
      const { confirmed, settled } = await navigateHost(url)
      if (settled?.url !== undefined) {
        // The user may already be editing the next address when the host replies.
        if (!addressFocusedRef.current) {
          setAddressValue(displayBrowserUrl(settled.url))
        }
        lastZoomResetUrlRef.current = settled.url
        resetBrowserZoomState()
      }
      return confirmed
    },
    [navigateHost, resetBrowserZoomState]
  )
  // The handoff leaves the address and zoom to the tab's new URL, which spares a draft typed while it waited.
  const navigateHandoff = useCallback(
    async (url: string) => (await navigateHost(url)).confirmed,
    [navigateHost]
  )

  useBrowserResumeHandoff({
    client,
    pageId: tab.browserPageId,
    tabUrl: tab.url,
    handoff: resumeHandoff,
    navigateTo: navigateHandoff,
    onResumed
  })

  const navigateToAddress = useCallback(
    async (address: string): Promise<boolean> => {
      const url = normalizeBrowserUrl(address)
      if (!url) {
        setError(translate('browser.pane.invalidUrl', 'Enter a valid URL.'))
        return false
      }
      // The user's own address replaces the page the drawn tab handed over.
      if (resumeHandoff) {
        onResumed?.(resumeHandoff)
      }
      return navigateTo(url)
    },
    [navigateTo, onResumed, resumeHandoff]
  )

  const { setViewportSurfaceNode, cancelGesture, pageInput, sendDialogCommand } =
    useMobileBrowserInteractions({
      client,
      pageCoveredRef,
      frameGeometry,
      frameMetadataRef,
      isAppActive: isMobileBrowserAppActive,
      layoutRef,
      onToast,
      pageParams,
      refusesInput,
      sendBrowserRequest,
      setDialog,
      setError,
      setZoom,
      zoomRef
    })

  useLayoutEffect(() => {
    cancelGestureRef.current = cancelGesture
  }, [cancelGesture])

  const controlsDisabled =
    !client ||
    presentedConnState !== 'connected' ||
    !tab.browserPageId ||
    screencastSupported !== true
  // Waits for anything still being typed, so it lands on the page it was typed into.
  const runPageCommand = useCallback(
    (send: BrowserPageCommandSend) => {
      void pageInput.queue([
        {
          run: async () => {
            cancelGestureRef.current()
            const confirmed = await sendBrowserRequest(
              async (rpc, page, options) => {
                await send(rpc, page, options)
                return true
              },
              { suppressError: true }
            )
            return confirmed === true
          }
        }
      ])
    },
    [pageInput, sendBrowserRequest]
  )
  const goBack = useCallback(() => {
    if (controlsDisabled || !tab.canGoBack) {
      return
    }
    runPageCommand(async (rpc, page, options) =>
      browserGoBack.interpret(await browserGoBack.request(rpc, page, options))
    )
  }, [controlsDisabled, runPageCommand, tab.canGoBack])
  const goForward = useCallback(() => {
    if (controlsDisabled || !tab.canGoForward) {
      return
    }
    runPageCommand(async (rpc, page, options) =>
      browserGoForward.interpret(await browserGoForward.request(rpc, page, options))
    )
  }, [controlsDisabled, runPageCommand, tab.canGoForward])
  const reloadPage = useCallback(() => {
    if (controlsDisabled) {
      return
    }
    runPageCommand(async (rpc, page, options) =>
      browserReload.interpret(await browserReload.request(rpc, page, options))
    )
  }, [controlsDisabled, runPageCommand])
  // As on desktop, the reload button doubles as Stop while the page loads.
  // An older paired desktop relaying to a newer server refuses browser.stop from a phone.
  const stopRelayed = useRouteRelaysCapability(BROWSER_MOBILE_STOP_RUNTIME_CAPABILITY)
  const showStop = hostSupport.stop && stopRelayed && tab.loading
  const stopPage = useCallback(() => {
    if (controlsDisabled) {
      return
    }
    // Not queued: Stop has to reach the host while an address navigation holds the queue.
    void sendBrowserRequest(
      async (rpc, page, options) =>
        browserStop.interpret(await browserStop.request(rpc, page, options)),
      { suppressError: true }
    )
  }, [controlsDisabled, sendBrowserRequest])

  // As on desktop's streamed pane: reloading the host's error page only refreshes it, so re-attempt the URL that failed.
  const retryFailedLoad = useCallback(() => {
    if (controlsDisabled) {
      return
    }
    void pageInput.queue([{ run: () => navigateTo(tab.loadError?.validatedUrl || tab.url) }])
  }, [controlsDisabled, navigateTo, pageInput, tab.loadError?.validatedUrl, tab.url])

  const proceedCertificate = useMobileBrowserCertificateProceed(
    client,
    worktreeId,
    tab.browserPageId
  )

  const selectBrowserViewMode = useCallback(
    (mode: MobileBrowserViewMode) => {
      if (!tab.browserPageId || browserViewMode === mode) {
        return
      }
      // Why: persist explicit page-scoped choices across remounts and app restarts.
      void saveMobileBrowserViewMode(worktreeId, tab.browserPageId, mode)
      resetBrowserZoomState()
    },
    [browserViewMode, resetBrowserZoomState, tab.browserPageId, worktreeId]
  )

  return (
    <MobileBrowserPaneView
      bare={bare}
      pageOverlay={pageOverlay}
      addressFocused={addressFocused}
      addressValue={addressValue}
      bottomInset={bottomInset}
      browserViewMode={browserViewMode}
      busy={busy}
      certificateTrustSupported={hostSupport.certificateTrust}
      connected={connState === 'connected'}
      controlsDisabled={controlsDisabled}
      dialog={dialog}
      pagePrompt={pagePrompts.prompt}
      answerPagePrompt={pagePrompts.answer}
      error={error}
      frameGeometry={frameGeometry}
      frameLayers={frameLayers}
      goBack={goBack}
      goForward={goForward}
      keyboardLift={keyboardLift}
      layoutRef={layoutRef}
      drawing={drawing}
      proceedCertificate={proceedCertificate}
      reconnectStream={reconnectStream}
      reloadPage={reloadPage}
      showStop={showStop}
      stopPage={stopPage}
      streamStopped={streamStopped}
      retryFailedLoad={retryFailedLoad}
      renderedFrameSource={renderedFrameSource}
      selectBrowserViewMode={selectBrowserViewMode}
      sendDialogCommand={sendDialogCommand}
      pageInput={pageInput}
      navigateToAddress={(address) => {
        // The submit event includes the final edit even before React renders it.
        void pageInput.queue([{ run: () => navigateToAddress(address) }])
      }}
      onToast={onToast}
      setAddressFocused={setAddressFocused}
      setAddressValue={setAddressValue}
      setLayout={setLayout}
      setViewportSurfaceNode={setViewportSurfaceNode}
      tab={tab}
      zoom={zoom}
    />
  )
}
