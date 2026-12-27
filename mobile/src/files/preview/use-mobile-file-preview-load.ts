import { useEffect, useRef, type RefObject } from 'react'
import type { MobileFilePreviewResult } from './mobile-file-preview-response'

function holdsPreview(preview: MobileFilePreviewResult): boolean {
  return preview.status === 'empty' || preview.status === 'ready'
}

/** Loads the preview on open and retries on connection changes until it holds the file. */
export function useMobileFilePreviewLoad(
  routeKey: string,
  preview: MobileFilePreviewResult,
  loadPreview: () => Promise<void>,
  revisionRef: RefObject<number>
): void {
  const previewRef = useRef(preview)
  const loadedRouteKeyRef = useRef<string | null>(null)
  useEffect(() => {
    previewRef.current = preview
  })
  useEffect(
    () => () => {
      revisionRef.current += 1
    },
    [revisionRef]
  )
  useEffect(() => {
    if (loadedRouteKeyRef.current !== routeKey || !holdsPreview(previewRef.current)) {
      loadedRouteKeyRef.current = routeKey
      void loadPreview()
      return () => {
        revisionRef.current += 1
      }
    }
    return undefined
  }, [loadPreview, revisionRef, routeKey])
}

/** Retries an unsettled load when a ready client/reader returns after a drop or swap. */
export function useRetryOnReadyResource<T>(
  readyResource: T | null,
  isSettled: boolean,
  onRetry: () => void
): void {
  const settledRef = useRef(isSettled)
  const onRetryRef = useRef(onRetry)
  const lastReadyRef = useRef<T | null>(readyResource)
  useEffect(() => {
    settledRef.current = isSettled
    onRetryRef.current = onRetry
  })
  useEffect(() => {
    const becameReady = readyResource !== null && readyResource !== lastReadyRef.current
    lastReadyRef.current = readyResource
    if (becameReady && !settledRef.current) {
      onRetryRef.current()
    }
  }, [readyResource])
}
