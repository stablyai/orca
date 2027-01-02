import { useCallback, useEffect, type RefObject } from 'react'
import { isLinkOpenModifier } from '@/lib/links/link-open-request'
import { appStoreActions } from '@/store/actions'
import type { PendingMarkdownAnchor } from '@/store/slices/editor/types/pending-editor-reveal'

/** Drops a heading held back by a reload or a failed read once the user acts first; call the result for edits no input event announces. */
export function useDropHeldMarkdownAnchor(
  heldAnchor: PendingMarkdownAnchor | null,
  surfaceRef?: RefObject<HTMLDivElement | null>
): () => void {
  const drop = useCallback(() => {
    if (heldAnchor) {
      appStoreActions.consumePendingMarkdownAnchor(heldAnchor)
    }
  }, [heldAnchor])

  useEffect(() => {
    if (!heldAnchor) {
      return
    }
    // Same scope as the rich viewport: keys and clicks anywhere, scrolling only over this document.
    const onKeyDown = (event: KeyboardEvent): void => {
      if (!isLinkOpenModifier(event)) {
        drop()
      }
    }
    const onScrollInput = (event: Event): void => {
      if (event.target instanceof Node && surfaceRef?.current?.contains(event.target)) {
        drop()
      }
    }
    const options = { capture: true, passive: true }
    window.addEventListener('keydown', onKeyDown, options)
    window.addEventListener('pointerdown', drop, options)
    window.addEventListener('wheel', onScrollInput, options)
    window.addEventListener('touchstart', onScrollInput, options)
    return () => {
      window.removeEventListener('keydown', onKeyDown, options)
      window.removeEventListener('pointerdown', drop, options)
      window.removeEventListener('wheel', onScrollInput, options)
      window.removeEventListener('touchstart', onScrollInput, options)
    }
  }, [drop, heldAnchor, surfaceRef])

  return drop
}
