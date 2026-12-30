import { useCallback, useEffect, type MutableRefObject } from 'react'
import { takesTyping } from '@/lib/text-input/focus/takes-typing'

/** Which part of the front browser tab gets the keyboard back; null when another field had it. */
export function getPaletteBrowserFocusTarget(
  focused: Element | null
): 'webview' | 'address-bar' | null {
  if (focused?.closest('[data-orca-browser-address-bar="true"]')) {
    return 'address-bar'
  }
  return focused instanceof HTMLElement && takesTyping(focused) ? null : 'webview'
}

// Prefer the exact pre-palette focus target; querySelector fallbacks may pick a retained background terminal.
export function resolvePaletteFocusRestoreTarget(
  preferredTarget: HTMLElement | null,
  doc: Document = document
): HTMLElement | null {
  if (preferredTarget && preferredTarget.isConnected) {
    return preferredTarget
  }
  const xterm = doc.querySelector('.xterm-helper-textarea')
  if (xterm instanceof HTMLElement) {
    return xterm
  }
  const monaco = doc.querySelector('.monaco-editor textarea')
  return monaco instanceof HTMLElement ? monaco : null
}

export function usePaletteFallbackFocus(
  outerFrameRef: MutableRefObject<number | null>,
  innerFrameRef: MutableRefObject<number | null>
): (preferredTarget?: HTMLElement | null) => void {
  const cancelFrames = useCallback((): void => {
    if (outerFrameRef.current !== null) {
      cancelAnimationFrame(outerFrameRef.current)
      outerFrameRef.current = null
    }
    if (innerFrameRef.current !== null) {
      cancelAnimationFrame(innerFrameRef.current)
      innerFrameRef.current = null
    }
  }, [innerFrameRef, outerFrameRef])

  useEffect(() => cancelFrames, [cancelFrames])

  return useCallback(
    (preferredTarget?: HTMLElement | null) => {
      cancelFrames()
      outerFrameRef.current = requestAnimationFrame(() => {
        outerFrameRef.current = null
        innerFrameRef.current = requestAnimationFrame(() => {
          innerFrameRef.current = null
          resolvePaletteFocusRestoreTarget(preferredTarget ?? null)?.focus({ preventScroll: true })
        })
      })
    },
    [cancelFrames, innerFrameRef, outerFrameRef]
  )
}
