import { useEffect, useMemo, useRef, useState } from 'react'
import { PixelRatio } from 'react-native'
import type { BrowserTouchLayout } from '../page-interaction/browser-touch-geometry'
import { buildMobileBrowserScreencastRequest } from './browser-screencast-request'
import {
  shouldSizeDesktopBrowserToPane,
  type BrowserStreamLayout,
  type MobileBrowserScreencastRequest,
  type MobileBrowserViewMode
} from './browser-screencast-request-parameters'

const BROWSER_LAYOUT_RESIZE_DEBOUNCE_MS = 150

export type SettledBrowserViewport = {
  layout: BrowserTouchLayout | null
  windowSize: BrowserStreamLayout
}

function roundedLayoutsEqual(
  a: BrowserStreamLayout | null,
  b: BrowserStreamLayout | null
): boolean {
  if (a === b) {
    return true
  }
  if (!a || !b) {
    return false
  }
  return (
    Math.round(a.width) === Math.round(b.width) && Math.round(a.height) === Math.round(b.height)
  )
}

/** Debounces live pane/window resizes while settling immediately on first measurement or clear. */
export function useSettledBrowserViewport(
  layout: BrowserTouchLayout | null,
  windowSize: BrowserStreamLayout
): SettledBrowserViewport {
  const { width: windowWidth, height: windowHeight } = windowSize
  const [settled, setSettled] = useState<SettledBrowserViewport>(() => ({
    layout,
    windowSize: { width: windowWidth, height: windowHeight }
  }))
  const settledRef = useRef(settled)

  useEffect(() => {
    const nextWindow = { width: windowWidth, height: windowHeight }
    const current = settledRef.current
    if (!layout || layout.width <= 0 || layout.height <= 0) {
      if (current.layout !== null) {
        const cleared = { layout: null, windowSize: nextWindow }
        settledRef.current = cleared
        setSettled(cleared)
      }
      return
    }
    if (
      roundedLayoutsEqual(current.layout, layout) &&
      roundedLayoutsEqual(current.windowSize, nextWindow) &&
      (current.layout === null ||
        shouldSizeDesktopBrowserToPane(current.layout, current.windowSize) ===
          shouldSizeDesktopBrowserToPane(layout, nextWindow))
    ) {
      return
    }
    const nextViewport = { layout, windowSize: nextWindow }
    if (!current.layout) {
      settledRef.current = nextViewport
      setSettled(nextViewport)
      return
    }
    const timer = setTimeout(() => {
      settledRef.current = nextViewport
      setSettled(nextViewport)
    }, BROWSER_LAYOUT_RESIZE_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [layout, windowHeight, windowWidth])

  return settled
}

/** Derives view-mode changes synchronously from a settled viewport and preserves object identity on no-op updates. */
export function useSettledBrowserScreencastRequest(
  settled: SettledBrowserViewport,
  browserViewMode: MobileBrowserViewMode
): MobileBrowserScreencastRequest | null {
  const computed = buildMobileBrowserScreencastRequest(
    settled.layout,
    PixelRatio.get(),
    browserViewMode,
    settled.windowSize
  )
  const format = computed?.format
  const quality = computed?.quality
  const maxWidth = computed?.maxWidth
  const maxHeight = computed?.maxHeight
  const maxStillFrameBytes = computed?.maxStillFrameBytes
  const viewportWidth = computed?.viewportWidth
  const viewportHeight = computed?.viewportHeight
  const deviceScaleFactor = computed?.deviceScaleFactor
  const mobile = computed?.mobile
  const everyNthFrame = computed?.everyNthFrame
  const minFrameIntervalMs = computed?.minFrameIntervalMs

  return useMemo(() => {
    if (
      format === undefined ||
      quality === undefined ||
      maxWidth === undefined ||
      maxHeight === undefined ||
      everyNthFrame === undefined ||
      minFrameIntervalMs === undefined
    ) {
      return null
    }
    return {
      format,
      quality,
      maxWidth,
      maxHeight,
      ...(maxStillFrameBytes !== undefined ? { maxStillFrameBytes } : {}),
      ...(viewportWidth !== undefined ? { viewportWidth } : {}),
      ...(viewportHeight !== undefined ? { viewportHeight } : {}),
      ...(deviceScaleFactor !== undefined ? { deviceScaleFactor } : {}),
      ...(mobile !== undefined ? { mobile } : {}),
      everyNthFrame,
      minFrameIntervalMs
    }
  }, [
    deviceScaleFactor,
    everyNthFrame,
    format,
    maxHeight,
    maxStillFrameBytes,
    maxWidth,
    minFrameIntervalMs,
    mobile,
    quality,
    viewportHeight,
    viewportWidth
  ])
}
