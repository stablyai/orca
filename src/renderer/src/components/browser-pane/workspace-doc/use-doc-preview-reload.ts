import { useCallback, type Dispatch, type RefObject, type SetStateAction } from 'react'
import {
  docPreviewReloadRemints,
  releaseDocPreviewGrant
} from '@/lib/browser/documents/doc-preview-grants'

/** Reload and hard reload for a preview. A hard reload releases the grant and mints a new one. */
export function useDocPreviewReload(args: {
  previewId: string
  failed: boolean
  reloadRef: RefObject<(() => void) | null>
  setRemintCount: Dispatch<SetStateAction<number>>
}): { handleReload: () => void; handleHardReload: () => void } {
  const { previewId, failed, reloadRef, setRemintCount } = args
  // Reconnect changes the grant’s pinned owner IDs; mint a new grant rather than reloading the same failure.
  const handleHardReload = useCallback(() => {
    releaseDocPreviewGrant(previewId)
    setRemintCount((count) => count + 1)
  }, [previewId, setRemintCount])

  const handleReload = useCallback(() => {
    // A relayed WSL host's grant wakes only for its open, so Reload re-mints from the click.
    if (!failed && reloadRef.current && !docPreviewReloadRemints(previewId)) {
      reloadRef.current()
      return
    }
    handleHardReload()
  }, [failed, handleHardReload, previewId, reloadRef])

  return { handleReload, handleHardReload }
}
