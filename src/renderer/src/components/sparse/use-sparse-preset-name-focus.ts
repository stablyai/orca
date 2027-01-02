import { useCallback, useRef, type RefObject } from 'react'
import { focusSparseNameIfOwned } from '@/components/sparse/sparse-preset-draft'

/** Focuses the editor's name field one frame after it opens, unless the field is gone by then. */
export function useSparsePresetNameFocus(triggerRef: RefObject<HTMLButtonElement | null>): {
  setNameInputNode: (node: HTMLInputElement | null) => void
  focusNameInputNextFrame: () => void
} {
  const nameInputRef = useRef<HTMLInputElement>(null)
  const nameInputFocusFrameRef = useRef<number | null>(null)

  const cancelNameInputFocusFrame = useCallback((): void => {
    if (nameInputFocusFrameRef.current === null) {
      return
    }
    cancelAnimationFrame(nameInputFocusFrameRef.current)
    nameInputFocusFrameRef.current = null
  }, [])

  const setNameInputNode = useCallback(
    (node: HTMLInputElement | null): void => {
      // Why: the queued draft focus is only valid while this input is mounted.
      if (!node) {
        cancelNameInputFocusFrame()
      }
      nameInputRef.current = node
    },
    [cancelNameInputFocusFrame]
  )

  const focusNameInputNextFrame = useCallback((): void => {
    cancelNameInputFocusFrame()
    nameInputFocusFrameRef.current = requestAnimationFrame(() => {
      nameInputFocusFrameRef.current = null
      focusSparseNameIfOwned(nameInputRef.current, triggerRef.current)
    })
  }, [cancelNameInputFocusFrame, triggerRef])

  return { setNameInputNode, focusNameInputNextFrame }
}
