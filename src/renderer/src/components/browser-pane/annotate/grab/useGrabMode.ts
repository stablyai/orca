import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type {
  BrowserGrabPayload,
  BrowserGrabResult,
  BrowserGrabScreenshot,
  BrowserSetGrabModeResult
} from '../../../../../../shared/browser/element-grab/browser-grab-types'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import { useMountedRef } from '@/hooks/useMountedRef'
import { getGrabEnableError } from './grab-enable-error'
import { useGrabEscapeKey } from './use-grab-escape-key'
import { useGuestEscape } from '../../host-guest/input/use-guest-escape'
import {
  ipcBrowserGuestToolsTransport,
  type BrowserGuestToolsTransport
} from '../browser-guest-tools-transport'
import { interceptAnnotateEscape } from '../palette/annotate-escape-interceptor'

export type GrabModeState = 'idle' | 'armed' | 'awaiting' | 'confirming' | 'error'

export type GrabModeHook = {
  state: GrabModeState
  cancelledByNavigation: boolean
  payload: BrowserGrabPayload | null
  /** Latest additive pick (Shift/Cmd/Ctrl+click) delivered while keeping the overlay armed. */
  additivePick: { payload: BrowserGrabPayload; seq: number } | null
  error: string | null
  /** Right-click selection opens the full action menu instead of auto-copying. */
  contextMenu: boolean
  toggle: () => void
  cancel: () => void
  /** Called after Copy — re-arms grab for another pick. */
  rearm: () => void
  /** Replaces the confirmed payload when DOM keyboard navigation steps parent/child/sibling. */
  replacePayload: (next: BrowserGrabPayload) => void
  /** Called after Attach to AI — exits grab mode entirely. */
  exit: () => void
  getOperationToken: () => number
  isCurrentOperationToken: (token: number) => boolean
  transport: BrowserGuestToolsTransport
  browserPageId?: string
}

let opIdCounter = 0
function nextOpId(): string {
  return `grab-${++opIdCounter}-${Date.now()}`
}

export function useGrabMode(
  browserPageId: string,
  transport: BrowserGuestToolsTransport = ipcBrowserGuestToolsTransport,
  paletteKeys = true
): GrabModeHook {
  const [state, setState] = useState<GrabModeState>('idle')
  const [cancelledByNavigation, setCancelledByNavigation] = useState(false)
  const [payload, setPayload] = useState<BrowserGrabPayload | null>(null)
  const [additivePick, setAdditivePick] = useState<{
    payload: BrowserGrabPayload
    seq: number
  } | null>(null)
  const additiveSeqRef = useRef(0)
  const [error, setError] = useState<string | null>(null)
  const [contextMenu, setContextMenu] = useState(false)
  const activeRequestIdRef = useRef<string | null>(null)
  const activeOpIdRef = useRef<string | null>(null)
  const grabTabIdRef = useRef<string | null>(null)
  const armGenerationRef = useRef(0)
  const browserTabIdRef = useRef(browserPageId)
  const mountedRef = useMountedRef()

  const getOperationToken = useCallback((): number => armGenerationRef.current, [])
  const isCurrentOperationToken = useCallback(
    (token: number): boolean =>
      mountedRef.current &&
      armGenerationRef.current === token &&
      grabTabIdRef.current !== null &&
      grabTabIdRef.current === browserTabIdRef.current,
    [mountedRef]
  )

  useLayoutEffect(() => {
    browserTabIdRef.current = browserPageId
  }, [browserPageId, transport])

  // Cancel on page departure so overlays cannot survive on another tab.
  useEffect(() => {
    return () => {
      const grabTabId = grabTabIdRef.current
      if (grabTabId) {
        armGenerationRef.current += 1
        void transport
          .cancelGrab({
            browserPageId: grabTabId,
            requestId: activeRequestIdRef.current ?? undefined
          })
          .catch(() => {})
        activeRequestIdRef.current = null
        grabTabIdRef.current = null
        activeOpIdRef.current = null
      }
    }
  }, [browserPageId, transport])

  const armAndAwait = useCallback(async () => {
    const tabId = browserPageId
    const armGeneration = (armGenerationRef.current += 1)
    grabTabIdRef.current = tabId
    setCancelledByNavigation(false)
    setState('armed')
    const requestId = nextOpId()
    activeRequestIdRef.current = requestId

    // A rejected invoke (lost reply) must end in the error state, not a stuck 'armed'.
    const setResult = await transport
      .setGrabMode({ browserPageId: tabId, enabled: true, requestId, paletteKeys })
      .catch((): BrowserSetGrabModeResult => ({ ok: false, reason: 'injection-failed' }))
    if (
      !mountedRef.current ||
      armGenerationRef.current !== armGeneration ||
      browserTabIdRef.current !== tabId ||
      grabTabIdRef.current !== tabId
    ) {
      const supersededBySameTab =
        armGenerationRef.current !== armGeneration && grabTabIdRef.current === tabId
      if (!supersededBySameTab) {
        void transport.cancelGrab({ browserPageId: tabId, requestId }).catch(() => {})
        if (grabTabIdRef.current === tabId) {
          grabTabIdRef.current = null
        }
      }
      return
    }
    if (!setResult.ok) {
      void transport.cancelGrab({ browserPageId: tabId, requestId }).catch(() => {})
      activeRequestIdRef.current = null
      grabTabIdRef.current = null
      setState('error')
      setError(getGrabEnableError(setResult.reason))
      return
    }

    const awaitLoop = async (): Promise<void> => {
      while (mountedRef.current && armGenerationRef.current === armGeneration) {
        const opId = nextOpId()
        activeOpIdRef.current = opId
        setState('awaiting')
        const result = await transport
          .awaitGrabSelection({ browserPageId: tabId, opId, requestId })
          .catch((): BrowserGrabResult => ({ opId, kind: 'error', reason: 'Selection failed' }))

        if (
          !mountedRef.current ||
          activeOpIdRef.current !== opId ||
          grabTabIdRef.current !== tabId
        ) {
          return
        }
        activeOpIdRef.current = null

        if (result.kind === 'selected' && result.additive === true) {
          setAdditivePick({ payload: result.payload, seq: ++additiveSeqRef.current })
          continue
        }

        if (result.kind === 'selected' || result.kind === 'context-selected') {
          let screenshot: BrowserGrabScreenshot | null = null
          // The screenshot crops the picked element by its private pick ID; without one there is nothing to crop.
          const selectionId = result.payload.page.selectionId
          try {
            const ssResult = selectionId
              ? await transport.captureSelectionScreenshot({
                  browserPageId: tabId,
                  rect: result.payload.target.rectViewport,
                  selectionId
                })
              : null
            if (ssResult?.ok) {
              screenshot = ssResult.screenshot as BrowserGrabScreenshot
            }
          } catch {
            // Screenshot failure is non-fatal
          }
          if (
            !mountedRef.current ||
            armGenerationRef.current !== armGeneration ||
            grabTabIdRef.current !== tabId
          ) {
            return
          }

          setContextMenu(result.kind === 'context-selected')
          setPayload({ ...result.payload, screenshot })
          setState('confirming')
          return
        }
        if (result.kind === 'cancelled') {
          // The picker can report navigation before the renderer receives its document event.
          setCancelledByNavigation(result.reason === 'navigation')
          grabTabIdRef.current = null
          setState('idle')
          setPayload(null)
          return
        }
        grabTabIdRef.current = null
        setState('error')
        const remoteNotReady =
          transport !== ipcBrowserGuestToolsTransport && result.reason === 'Guest not ready'
        setError(remoteNotReady ? getGrabEnableError('not-ready') : result.reason)
        return
      }
    }
    await awaitLoop()
  }, [browserPageId, mountedRef, paletteKeys, transport])

  const cancel = useCallback(() => {
    const targetTabId = grabTabIdRef.current
    armGenerationRef.current += 1
    // Navigation cancels every page's capture; an idle page has nothing in main to tear down.
    if (targetTabId !== null) {
      void transport
        .cancelGrab({
          browserPageId: targetTabId,
          requestId: activeRequestIdRef.current ?? undefined
        })
        .catch(() => {})
    }
    activeRequestIdRef.current = null
    activeOpIdRef.current = null
    grabTabIdRef.current = null
    setState('idle')
    setPayload(null)
    setAdditivePick(null)
    setError(null)
    setContextMenu(false)
  }, [transport])

  useEffect(() => {
    if (state !== 'confirming' || !payload) {
      return
    }
    let live = true
    let checking = false
    // A rearm moves the live request refs before this effect cleans up; a reply for this pick must not cancel it.
    const generation = armGenerationRef.current
    const stop = installWindowVisibilityInterval({
      intervalMs: 300,
      slowWhileUnfocused: true,
      run: () => {
        if (checking) {
          return
        }
        checking = true
        void transport
          .grabPickedElementPresent({
            browserPageId,
            selectionId: payload.page.selectionId ?? payload.page.capturedAt
          })
          .catch(() => null)
          .then((present) => {
            checking = false
            if (live && present === false && armGenerationRef.current === generation) {
              cancel()
            }
          })
      }
    })
    return () => {
      live = false
      stop()
    }
  }, [browserPageId, cancel, payload, state, transport])

  useEffect(
    () =>
      transport.onGrabPolicyRetired?.((args) => {
        if (args.browserPageId === browserPageId && args.requestId === activeRequestIdRef.current) {
          cancel()
          setState('error')
          setError(getGrabEnableError('injection-failed'))
        }
      }),
    [browserPageId, cancel, transport]
  )

  const toggle = useCallback(() => {
    if ((state === 'idle' || state === 'error') && grabTabIdRef.current === null) {
      setError(null)
      setPayload(null)
      setContextMenu(false)
      void armAndAwait()
    } else {
      cancel()
    }
  }, [state, armAndAwait, cancel])

  // Copy rearms for another pick; attaching exits so the user can continue in chat.
  const rearm = useCallback(() => {
    // Close the confirming menu before async rearm IPC; otherwise it flashes during the gap.
    setState('armed')
    setPayload(null)
    setError(null)
    setContextMenu(false)
    void armAndAwait()
  }, [armAndAwait])

  const replacePayload = useCallback((next: BrowserGrabPayload) => {
    setPayload(next)
  }, [])

  const exit = cancel

  useGrabEscapeKey(browserPageId, state !== 'idle', cancel)

  // Includes the copy toast's wait before rearming, while the page still has focus.
  const cancelUnlessIntercepted = useCallback(() => {
    if (!interceptAnnotateEscape(browserPageId)) {
      cancel()
    }
  }, [browserPageId, cancel])
  useGuestEscape(browserPageId, state !== 'idle', cancelUnlessIntercepted)

  return {
    state,
    cancelledByNavigation,
    payload,
    additivePick,
    error,
    contextMenu,
    toggle,
    cancel,
    rearm,
    replacePayload,
    exit,
    getOperationToken,
    isCurrentOperationToken,
    transport,
    browserPageId
  }
}
