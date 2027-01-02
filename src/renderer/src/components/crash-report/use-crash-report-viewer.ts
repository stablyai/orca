import { useCallback, useRef, useState, type MutableRefObject } from 'react'
import type { GitHubViewer } from '#shared/github/pull-requests/pull-request-types'

/** The signed-in GitHub account that a crash report names as its sender; null while unknown. */
export function useCrashReportViewer(mountedRef: MutableRefObject<boolean>): {
  viewer: GitHubViewer | null
  loadViewer: () => void
  clearViewer: () => void
} {
  const [viewer, setViewer] = useState<GitHubViewer | null>(null)
  // Sequence viewer lookups so late close/reopen results cannot supply a stale submission identity.
  const viewerRequestIdRef = useRef(0)

  const clearViewer = useCallback((): void => {
    viewerRequestIdRef.current += 1
    setViewer(null)
  }, [])

  const loadViewer = useCallback((): void => {
    const requestId = ++viewerRequestIdRef.current
    setViewer(null)
    void window.api.gh
      .viewer()
      .then((nextViewer) => {
        if (mountedRef.current && requestId === viewerRequestIdRef.current) {
          setViewer(nextViewer)
        }
      })
      .catch((error) => {
        if (mountedRef.current && requestId === viewerRequestIdRef.current) {
          setViewer(null)
          console.error('Failed to load GitHub viewer for crash report:', error)
        }
      })
  }, [mountedRef])

  return { viewer, loadViewer, clearViewer }
}
