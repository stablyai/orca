import { useLayoutEffect, useState, type RefObject } from 'react'
import type { McpAppDisplayMode } from '../../../../../shared/mcp-apps/mcp-app-protocol'

/** Where a lifted view is drawn, in window coordinates. */
export type NativeChatMcpAppLiftedBox = { top: number; left: number; width: number; height: number }

const FLOATING_WIDTH = 400
const FLOATING_HEIGHT = 300
const FLOATING_MARGIN = 12

function boxIn(pane: DOMRect, mode: McpAppDisplayMode): NativeChatMcpAppLiftedBox {
  if (mode === 'fullscreen') {
    return { top: pane.top, left: pane.left, width: pane.width, height: pane.height }
  }
  const width = Math.max(0, Math.min(FLOATING_WIDTH, pane.width - 2 * FLOATING_MARGIN))
  const height = Math.max(0, Math.min(FLOATING_HEIGHT, pane.height - 2 * FLOATING_MARGIN))
  return {
    top: pane.bottom - FLOATING_MARGIN - height,
    left: pane.right - FLOATING_MARGIN - width,
    width,
    height
  }
}

/**
 * The box of a lifted view: an enlarged one fills its chat's transcript, above the composer; a
 * floating one sits in the transcript's corner. Null while the view is inline.
 */
export function useNativeChatMcpAppLiftedBox(
  anchorRef: RefObject<Element | null>,
  mode: McpAppDisplayMode
): NativeChatMcpAppLiftedBox | null {
  const [box, setBox] = useState<NativeChatMcpAppLiftedBox | null>(null)
  useLayoutEffect(() => {
    if (mode === 'inline') {
      return
    }
    const pane =
      anchorRef.current?.closest('[data-native-chat-scroll]')?.parentElement ??
      document.documentElement
    const measure = (): void => {
      const next = boxIn(pane.getBoundingClientRect(), mode)
      setBox((shown) =>
        shown &&
        shown.top === next.top &&
        shown.left === next.left &&
        shown.width === next.width &&
        shown.height === next.height
          ? shown
          : next
      )
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(pane)
    window.addEventListener('resize', measure)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [anchorRef, mode])
  return mode === 'inline' ? null : box
}
