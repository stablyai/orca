import { useEffect, useRef, type RefObject } from 'react'

/** Loads as the document opens and again each time `loadPreview` changes with the connection, except
 *  while `keepLoaded`: a loaded, unedited preview stays through a dropped link instead of downloading again. */
export function useMobileFilePreviewAutoLoad(
  loadPreview: () => Promise<void>,
  keepLoaded: boolean,
  revisionRef: RefObject<number>
): void {
  const keepLoadedRef = useRef(keepLoaded)
  useEffect(() => {
    keepLoadedRef.current = keepLoaded
  })
  useEffect(() => {
    if (keepLoadedRef.current) {
      return
    }
    void loadPreview()
    return () => {
      revisionRef.current += 1
    }
  }, [loadPreview, revisionRef])
}
