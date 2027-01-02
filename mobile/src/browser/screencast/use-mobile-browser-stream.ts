import { translate } from '../../i18n/mobile-i18n'
import { useEffect, useMemo, useState, type Dispatch, type SetStateAction } from 'react'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { BrowserScreencastFrameMetadata } from './browser-screencast-protocol'
import type { MobileBrowserViewMode } from './browser-screencast-request-parameters'
import {
  useSettledBrowserScreencastRequest,
  type SettledBrowserViewport
} from './use-settled-browser-screencast-request'
import {
  MAX_ZOOM,
  MIN_ZOOM,
  browserFrameMetadataEqual,
  cacheBrowserFrame,
  getCachedBrowserFrame
} from './mobile-browser-frame-state'
import {
  clampBrowserZoomState,
  computeBrowserFrameGeometry,
  type BrowserTouchLayout,
  type BrowserZoomState
} from '../page-interaction/browser-touch-geometry'
import type { MobileBrowserTab } from '../../session/tabs/mobile-session-tabs'
import {
  handleBrowserScreencastEvent,
  readScreencastReady,
  type BrowserDialogState,
  type ScreencastEvent
} from './mobile-browser-stream-events'
import { createBrowserFramePacer } from './browser-frame-pacer'
import { createBrowserScreencastAckScheduler } from './browser-screencast-ack-scheduler'
import { useMobileBrowserRequest } from '../page-interaction/use-mobile-browser-request'
import { notePositionedWheelSupport } from '../page-interaction/use-mobile-browser-wheel-queue'

type MobileBrowserStreamArgs = {
  keepsTypedAddressRef: { current: boolean }
  binaryScreencastGranted: boolean
  browserViewMode: MobileBrowserViewMode
  busyRef: { current: boolean }
  cacheKey: string | null
  client: RpcClient | null
  connected: boolean
  frameMetadata: BrowserScreencastFrameMetadata | null
  frameMetadataRef: { current: BrowserScreencastFrameMetadata | null }
  /** Null while the app is away or the screen is covered; each return to the foreground is a new value. */
  foregroundVisit: number | null
  hostName: string | null
  onToast: (message: string) => void
  /** The phone draws the page itself, so nothing is streamed. */
  paused: boolean
  initialFrameUri: string | null
  lastStreamCacheKeyRef: { current: string | null }
  lastZoomResetUrlRef: { current: string }
  layout: BrowserTouchLayout | null
  settledViewport: SettledBrowserViewport
  resetBrowserZoomState: () => void
  screencastSupported: boolean | null
  setAddressValue: Dispatch<SetStateAction<string>>
  setBusy: Dispatch<SetStateAction<boolean>>
  setDialog: Dispatch<SetStateAction<BrowserDialogState | null>>
  /** The host streams page prompts and relays their answers (browser.page-prompts.v1). */
  pagePromptsSupported: boolean
  /** Takes the stream's prompt and download events; true when it handled one. */
  handlePageEvent: (payload: unknown) => boolean
  clearPagePrompt: () => void
  setError: Dispatch<SetStateAction<string | null>>
  setFrameMetadata: Dispatch<SetStateAction<BrowserScreencastFrameMetadata | null>>
  setZoom: Dispatch<SetStateAction<BrowserZoomState>>
  streamGenerationRef: { current: number }
  tab: MobileBrowserTab
  worktreeId: string
  zoomRef: { current: BrowserZoomState }
}

function noPictureMessage(hostName: string | null): string {
  return hostName
    ? translate(
        'browser.stream.noPictureFrom',
        'No picture from {{host}}. Its display may be off.',
        { host: hostName }
      )
    : translate(
        'browser.stream.noPicture',
        'No picture from your computer. Its display may be off.'
      )
}

export function useMobileBrowserStream(args: MobileBrowserStreamArgs) {
  const {
    keepsTypedAddressRef,
    binaryScreencastGranted,
    browserViewMode,
    busyRef,
    cacheKey,
    client,
    connected,
    frameMetadata,
    frameMetadataRef,
    foregroundVisit,
    hostName,
    onToast,
    paused,
    initialFrameUri,
    lastStreamCacheKeyRef,
    lastZoomResetUrlRef,
    layout,
    settledViewport,
    resetBrowserZoomState,
    screencastSupported,
    setAddressValue,
    setBusy,
    setDialog,
    pagePromptsSupported,
    handlePageEvent,
    clearPagePrompt,
    setError,
    setFrameMetadata,
    setZoom,
    streamGenerationRef,
    tab,
    worktreeId,
    zoomRef
  } = args

  const { pageParams, refusesInput, sendBrowserRequest } = useMobileBrowserRequest({
    busyRef,
    client,
    connected,
    onToast,
    pageId: tab.browserPageId,
    setBusy,
    setError,
    worktreeId
  })

  const [frameUri, setFrameUri] = useState(initialFrameUri)
  // A stopped stream sends nothing more, so the last frame stays until the person reconnects.
  const [streamStopped, setStreamStopped] = useState<string | null>(null)
  const [reconnectRequest, setReconnectRequest] = useState(0)
  const [framePacer] = useState(() =>
    createBrowserFramePacer({
      initialUri: initialFrameUri,
      setFrameUri,
      // Why: at the flip, so touch mapping uses the geometry of the frame on screen.
      onShown: ({ frame, cacheKey: shownCacheKey, uri }) => {
        cacheBrowserFrame(shownCacheKey, { uri, metadata: frame.metadata })
        if (!browserFrameMetadataEqual(frameMetadataRef.current, frame.metadata)) {
          frameMetadataRef.current = frame.metadata
          setFrameMetadata(frame.metadata)
        }
        if (busyRef.current) {
          busyRef.current = false
          setBusy(false)
        }
      }
    })
  )

  const streamRequest = useSettledBrowserScreencastRequest(settledViewport, browserViewMode)

  const frameGeometry = useMemo(
    () => computeBrowserFrameGeometry(layout, frameMetadata),
    [frameMetadata, layout]
  )

  useEffect(() => {
    if (!frameGeometry) {
      return
    }
    setZoom((current) => {
      const next = clampBrowserZoomState(current, frameGeometry, MIN_ZOOM, MAX_ZOOM)
      if (
        next.scale === current.scale &&
        next.offsetX === current.offsetX &&
        next.offsetY === current.offsetY
      ) {
        return current
      }
      // Clamp pan after rotation/layout shrink so zoom state cannot retain invalid previous geometry.
      zoomRef.current = next
      return next
    })
  }, [frameGeometry])

  useEffect(() => {
    streamGenerationRef.current += 1
    const generation = streamGenerationRef.current
    const sameStream = Boolean(cacheKey) && lastStreamCacheKeyRef.current === cacheKey
    lastStreamCacheKeyRef.current = cacheKey
    if (sameStream && framePacer.hasFrame()) {
      framePacer.reset()
    } else {
      const cachedFrame = getCachedBrowserFrame(cacheKey)
      framePacer.replace(cachedFrame?.uri ?? null)
      frameMetadataRef.current = cachedFrame?.metadata ?? null
      setFrameMetadata(cachedFrame?.metadata ?? null)
    }
    setDialog(null)
    // The host replays prompts it still holds to the new stream.
    clearPagePrompt()
    setError(null)
    setStreamStopped(null)
    if (
      paused ||
      !client ||
      !connected ||
      !binaryScreencastGranted ||
      screencastSupported === false ||
      !tab.browserPageId ||
      foregroundVisit === null ||
      !streamRequest
    ) {
      busyRef.current = false
      setBusy(false)
      if (paused || !connected) {
        // The header says so; the last picture stays.
        return
      }
      if (!binaryScreencastGranted) {
        // Check app-local limitation before desktop reply; desktop updates cannot change phone build.
        setError(
          translate('browser.stream.updateApp', 'Update the Orca app to stream browser tabs here.')
        )
      } else if (screencastSupported === false) {
        // Every host new enough to pair streams when it has a browser window, so a refusal means it has none.
        setError(
          translate('browser.stream.hostCannotStream', "This host can't stream browser tabs here.")
        )
      } else if (!tab.browserPageId) {
        setError(translate('browser.stream.pageUnavailable', 'Browser page is not available yet.'))
      }
      return
    }
    // The subscription stays open after the timeout, so a late first frame clears the notice.
    let timedOut = false
    let answered = false
    let startupTimer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
      if (streamGenerationRef.current !== generation) {
        return
      }
      timedOut = true
      busyRef.current = false
      setBusy(false)
      setStreamStopped(
        answered
          ? noPictureMessage(hostName)
          : translate('browser.stream.timedOut', 'Browser stream timed out.')
      )
    }, 15_000)
    const clearStartupTimer = (): void => {
      if (startupTimer) {
        clearTimeout(startupTimer)
        startupTimer = null
      }
    }
    if (screencastSupported === null) {
      // The computer has yet to say what it offers; its answer starts the stream.
      return clearStartupTimer
    }
    const worktree = `id:${worktreeId}`
    const ackScheduler = createBrowserScreencastAckScheduler({
      client,
      worktree,
      isCurrent: () => streamGenerationRef.current === generation
    })
    const unsubscribe = client.subscribe(
      'browser.screencast',
      {
        worktree,
        page: tab.browserPageId,
        ...streamRequest,
        ...(streamRequest.mobile ? { fitMobileViewport: true } : {}),
        frameAck: 1,
        positionedWheel: 1,
        ...(pagePromptsSupported ? { pagePrompts: 1 } : {}),
        clipboardWrites: 1,
        downloads: 1
      },
      (payload) => {
        if (streamGenerationRef.current !== generation) {
          return
        }
        const ready = readScreencastReady(payload)
        if (ready) {
          answered = true
          ackScheduler.setSubscriptionId(ready.frameAck === true ? ready.subscriptionId : null)
          if (ready.positionedWheel) {
            notePositionedWheelSupport(client)
          }
        }
        if (handlePageEvent(payload)) {
          return
        }
        handleBrowserScreencastEvent({
          keepsTypedAddressRef,
          busyRef,
          clearStartupTimer,
          event: payload as ScreencastEvent,
          lastZoomResetUrlRef,
          resetBrowserZoomState,
          setAddressValue,
          setBusy,
          setDialog,
          setStreamStopped
        })
      },
      {
        onBinaryFrame: (frame) => {
          if (streamGenerationRef.current !== generation) {
            return
          }
          clearStartupTimer()
          if (timedOut) {
            timedOut = false
            setStreamStopped(null)
          }
          if (cacheKey) {
            framePacer.push(frame, cacheKey, ackScheduler.ack)
          } else {
            ackScheduler.ack(frame.seq)
          }
        }
      }
    )
    return () => {
      clearStartupTimer()
      ackScheduler.dispose()
      framePacer.reset()
      unsubscribe()
    }
  }, [
    binaryScreencastGranted,
    clearPagePrompt,
    client,
    connected,
    foregroundVisit,
    handlePageEvent,
    pagePromptsSupported,
    paused,
    framePacer,
    reconnectRequest,
    resetBrowserZoomState,
    screencastSupported,
    streamRequest,
    cacheKey,
    tab.browserPageId,
    worktreeId
  ])

  // Why: only mounts the layers; memoized so parent re-renders never hand Image a fresh source object pointing at frame #0.
  const renderedFrameSource = useMemo(() => (frameUri ? { uri: frameUri } : null), [frameUri])

  return {
    frameGeometry,
    frameLayers: framePacer.layers,
    pageParams,
    reconnectStream: () => setReconnectRequest((current) => current + 1),
    refusesInput,
    renderedFrameSource,
    sendBrowserRequest,
    streamStopped
  }
}
