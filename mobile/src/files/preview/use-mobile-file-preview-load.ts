import { useEffect, useRef, type RefObject } from 'react'
import type { MobileFilePreviewResult } from './mobile-file-preview-response'
import type { MobileFilePreviewRouteState } from './mobile-file-preview-route'

/** Whether the preview holds the whole file. Media downloads after it is ready, so a reconnect still
 *  has to restart a download that was cut off. */
function holdsFile(preview: MobileFilePreviewResult): boolean {
  return preview.status === 'empty' || (preview.status === 'ready' && preview.kind !== 'media')
}

/** Loads the preview as the route opens, and again when the connection changes until the file is here:
 *  a dropped connection keeps a file already on screen instead of clearing and downloading it again.
 *  Opening the route again still reads the file afresh. */
export function useMobileFilePreviewLoad(
  route: MobileFilePreviewRouteState,
  preview: MobileFilePreviewResult,
  loadPreview: () => Promise<void>,
  revisionRef: RefObject<number>,
  drafts: {
    draftContentRef: RefObject<string>
    savedContentRef: RefObject<string>
    saveError: string
  }
): void {
  const { draftContentRef, savedContentRef, saveError } = drafts
  const previewRef = useRef(preview)
  const saveErrorRef = useRef(saveError)
  const loadedRouteRef = useRef<MobileFilePreviewRouteState | null>(null)
  useEffect(() => {
    previewRef.current = preview
    saveErrorRef.current = saveError
  })
  useEffect(() => {
    // A load also clears "Waiting for host…", which an edit undone while offline leaves behind.
    const editing =
      draftContentRef.current !== savedContentRef.current || saveErrorRef.current !== ''
    if (loadedRouteRef.current !== route || !holdsFile(previewRef.current) || editing) {
      loadedRouteRef.current = route
      void loadPreview()
    }
    return () => {
      revisionRef.current += 1
    }
  }, [draftContentRef, loadPreview, revisionRef, route, savedContentRef])
}
