import { useCallback, useEffect, type RefObject } from 'react'
import { registerPdfReader, recordPdfReaderMovement } from '@/lib/editor/pdf/pdf-reader-intent'
import { watchUserScrollInput } from './pdf-viewer-session-input'
import type { createPendingPdfPageRequest } from './pdf-pending-page-request'

export function usePdfReaderMovement(
  containerRef: RefObject<HTMLDivElement | null>,
  fileId: string | undefined,
  viewStateId: string | undefined,
  pendingRef: RefObject<ReturnType<typeof createPendingPdfPageRequest> | null>
): () => void {
  const record = useCallback(() => {
    if (fileId && viewStateId) {
      recordPdfReaderMovement(fileId, viewStateId)
    }
  }, [fileId, viewStateId])
  useEffect(() => {
    const container = containerRef.current
    if (!container || !fileId || !viewStateId) {
      return
    }
    const unregister = registerPdfReader(fileId, viewStateId)
    const unwatch = watchUserScrollInput(container, record)
    return () => {
      unwatch()
      unregister()
    }
  }, [containerRef, fileId, viewStateId, record])
  return useCallback(() => {
    record()
    pendingRef.current?.complete()
  }, [pendingRef, record])
}
