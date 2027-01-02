// Polls stills of one agent-driven page; frames are cached so a card flipped back shows its last view at once.
import { useEffect, useRef, useState } from 'react'
import {
  getWindowParkVisible,
  subscribeWindowParkVisibility
} from '@/lib/window-activity/window-park-visibility'
import {
  BROWSER_AGENT_PREVIEW_MAX_WIDTH,
  type BrowserAgentPreviewCaptureArgs,
  type BrowserAgentPreviewFrame
} from '#shared/browser/automation/browser-agent-preview-contract'

const BUSY_INTERVAL_MS = 700
const IDLE_INTERVAL_MS = 1_800
const MAX_CACHED_FRAMES = 16

const lastFrameByPage = new Map<string, BrowserAgentPreviewFrame>()

function rememberFrame(pageId: string, frame: BrowserAgentPreviewFrame): void {
  lastFrameByPage.delete(pageId)
  lastFrameByPage.set(pageId, frame)
  if (lastFrameByPage.size > MAX_CACHED_FRAMES) {
    const oldest = lastFrameByPage.keys().next().value
    if (oldest !== undefined) {
      lastFrameByPage.delete(oldest)
    }
  }
}

export function pruneBrowserAgentPreviewFrames(cards: readonly { pageId: string }[]): void {
  for (const pageId of lastFrameByPage.keys()) {
    if (!cards.some((card) => card.pageId === pageId)) {
      lastFrameByPage.delete(pageId)
    }
  }
}

async function captureStillSafely(
  capture: (args: BrowserAgentPreviewCaptureArgs) => Promise<BrowserAgentPreviewFrame | null>,
  browserPageId: string,
  maxWidth: number
): Promise<BrowserAgentPreviewFrame | null> {
  try {
    return await capture({ browserPageId, maxWidth })
  } catch {
    // A failed still keeps the last one; the next tick tries again.
    return null
  }
}

/** Captures while `live`; a chained timeout, never an interval, so a slow capture never piles up. */
export function useBrowserAgentPreviewFrame(
  pageId: string,
  live: boolean,
  busy: boolean,
  cssWidth: number,
  ownsFrame: (pageId: string) => boolean
): BrowserAgentPreviewFrame | null {
  const [frame, setFrame] = useState<BrowserAgentPreviewFrame | null>(
    () => lastFrameByPage.get(pageId) ?? null
  )
  const busyRef = useRef(busy)
  const wakeRef = useRef<(() => void) | null>(null)

  useEffect(() => {
    const wasBusy = busyRef.current
    busyRef.current = busy
    if (!wasBusy && busy) {
      wakeRef.current?.()
    }
  }, [busy])

  // oxlint-disable-next-line react-doctor/effect-needs-cleanup -- cleanup sets `cancelled`, removes visibility listener, and clears the one pending tick.
  useEffect(() => {
    setFrame(lastFrameByPage.get(pageId) ?? null)
    const capture = live ? window.api?.browser.captureAgentPreview : undefined
    let cancelled = false
    let inFlight = false
    let timer: ReturnType<typeof setTimeout> | null = null
    const maxWidth = Math.min(
      BROWSER_AGENT_PREVIEW_MAX_WIDTH,
      Math.round(cssWidth * (window.devicePixelRatio || 1))
    )

    const clearPending = (): void => {
      if (timer !== null) {
        clearTimeout(timer)
        timer = null
      }
    }

    const canCapture = (): boolean => !cancelled && getWindowParkVisible() && ownsFrame(pageId)

    const tick = async (): Promise<void> => {
      clearPending()
      if (inFlight || !capture || !canCapture()) {
        return
      }
      inFlight = true
      const next = await captureStillSafely(capture, pageId, maxWidth)
      inFlight = false
      if (!canCapture()) {
        return
      }
      if (next) {
        rememberFrame(pageId, next)
        setFrame(next)
      }
      timer = setTimeout(() => void tick(), busyRef.current ? BUSY_INTERVAL_MS : IDLE_INTERVAL_MS)
    }

    const wake = (): void => {
      void tick()
    }
    const onVisibilityChange = (): void => {
      if (!getWindowParkVisible()) {
        clearPending()
      } else {
        wake()
      }
    }

    wakeRef.current = wake
    const unsubscribe = capture ? subscribeWindowParkVisibility(onVisibilityChange) : undefined
    if (capture) {
      void tick()
    }

    return () => {
      cancelled = true
      if (wakeRef.current === wake) {
        wakeRef.current = null
      }
      unsubscribe?.()
      clearPending()
    }
  }, [pageId, live, cssWidth, ownsFrame])

  return frame
}
