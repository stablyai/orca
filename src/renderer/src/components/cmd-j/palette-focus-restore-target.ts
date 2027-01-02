import { useCallback, useEffect, type MutableRefObject } from 'react'
import { returnFocusAfterCancel } from '@/components/dismiss/use-cancelled-dialog-focus'
import { takesTyping } from '@/lib/text-input/focus/takes-typing'

/** Whether the user was typing outside the browser tab; an inline rename is gone once search takes focus. */
export function returnsToFieldOutsideBrowser(
  browserTarget: 'webview' | 'address-bar',
  focused: HTMLElement | null
): boolean {
  return browserTarget === 'webview' && focused?.isConnected === true && takesTyping(focused)
}

/** Gives the keyboard back to where it was; when that is gone, to the tab in front and not to any other. */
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
          returnFocusAfterCancel(preferredTarget)
        })
      })
    },
    [cancelFrames, innerFrameRef, outerFrameRef]
  )
}
