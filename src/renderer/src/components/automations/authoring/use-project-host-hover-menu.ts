import { useCallback, useEffect, useRef, useState } from 'react'

/** Which project's host menu is open. It stays open while the pointer is on its row or its list. */
export function useProjectHostHoverMenu(): {
  hostMenuProjectKey: string | null
  setHostMenuProjectKey: (projectKey: string | null) => void
  setHostMenuHover: (projectKey: string, region: 'row' | 'content', hovered: boolean) => void
  closeHostMenu: () => void
} {
  const [hostMenuProjectKey, setHostMenuProjectKey] = useState<string | null>(null)
  const hostMenuCloseTimerRef = useRef<number | null>(null)
  const hostMenuHoverRef = useRef<{
    projectKey: string | null
    row: boolean
    content: boolean
  }>({ projectKey: null, row: false, content: false })

  const clearHostMenuCloseTimer = useCallback(() => {
    if (hostMenuCloseTimerRef.current !== null) {
      window.clearTimeout(hostMenuCloseTimerRef.current)
      hostMenuCloseTimerRef.current = null
    }
  }, [])

  const resetHostMenuHover = useCallback(() => {
    hostMenuHoverRef.current = { projectKey: null, row: false, content: false }
  }, [])

  const setHostMenuHover = useCallback(
    (projectKey: string, region: 'row' | 'content', hovered: boolean) => {
      clearHostMenuCloseTimer()
      if (hostMenuHoverRef.current.projectKey !== projectKey) {
        hostMenuHoverRef.current = { projectKey, row: false, content: false }
      }
      hostMenuHoverRef.current[region] = hovered
      if (hovered) {
        setHostMenuProjectKey(projectKey)
        return
      }
      hostMenuCloseTimerRef.current = window.setTimeout(() => {
        const hover = hostMenuHoverRef.current
        if (hover.projectKey === projectKey && !hover.row && !hover.content) {
          setHostMenuProjectKey((current) => (current === projectKey ? null : current))
          resetHostMenuHover()
        }
        hostMenuCloseTimerRef.current = null
      }, 100)
    },
    [clearHostMenuCloseTimer, resetHostMenuHover]
  )

  useEffect(() => clearHostMenuCloseTimer, [clearHostMenuCloseTimer])

  // Unlike setting the key to null, this also forgets where the pointer was.
  const closeHostMenu = useCallback(() => {
    setHostMenuProjectKey(null)
    resetHostMenuHover()
  }, [resetHostMenuHover])

  return { hostMenuProjectKey, setHostMenuProjectKey, setHostMenuHover, closeHostMenu }
}
