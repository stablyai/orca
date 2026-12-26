import { useCallback, type Dispatch, type RefObject, type SetStateAction } from 'react'
import {
  docPreviewReloadRemints,
  releaseDocPreviewGrant
} from '@/lib/browser/documents/doc-preview-grants'
import type { DocPreviewRemintState } from '@/lib/browser/documents/doc-preview-host-readiness'

/** Reload and hard reload for a preview. A hard reload releases the grant and mints a new one. */
export function useDocPreviewReload(args: {
  previewId: string
  failed: boolean
  reloadRef: RefObject<(() => void) | null>
  manualTargetKey: string
  setRemint: Dispatch<SetStateAction<DocPreviewRemintState>>
}): {
  handleReload: () => void
  handleHardReload: () => void
  handleAutoHardReload: () => void
} {
  const { previewId, failed, reloadRef, manualTargetKey, setRemint } = args
  // Reconnect changes the grant’s pinned owner IDs; mint a new grant rather than reloading the same failure.
  const handleHardReload = useCallback(() => {
    releaseDocPreviewGrant(previewId)
    setRemint((current) => ({
      count: current.count + 1,
      source: 'manual',
      targetKey: manualTargetKey
    }))
  }, [manualTargetKey, previewId, setRemint])

  const handleAutoHardReload = useCallback(() => {
    releaseDocPreviewGrant(previewId)
    setRemint((current) => ({
      count: current.count + 1,
      source: 'auto-recovery',
      targetKey: null
    }))
  }, [previewId, setRemint])

  const handleReload = useCallback(() => {
    // A relayed WSL host's grant wakes only for its open, so Reload re-mints from the click.
    if (!failed && reloadRef.current && !docPreviewReloadRemints(previewId)) {
      reloadRef.current()
      return
    }
    handleHardReload()
  }, [failed, handleHardReload, previewId, reloadRef])

  return { handleReload, handleHardReload, handleAutoHardReload }
}
