import { useEffect } from 'react'
import { useAppStore } from '@/store/index'

const loadClosedEditorTabController = () => import('./closed-editor-tab-controller')

/** Defer loading Monaco URI and editor model-lifetime cleanup until the first editor file opens. */
export function useClosedEditorTabCleanup(): void {
  useEffect(() => {
    let disposed = false
    let cleanup: (() => void) | null = null
    let loading = false

    const attach = (): void => {
      if (loading || disposed) {
        return
      }
      loading = true
      void loadClosedEditorTabController().then(({ attachClosedEditorTabCleanup }) => {
        if (!disposed) {
          cleanup = attachClosedEditorTabCleanup(useAppStore)
        }
      })
    }

    if (useAppStore.getState().openFiles.length > 0) {
      attach()
      return () => {
        disposed = true
        cleanup?.()
      }
    }

    const unsubscribe = useAppStore.subscribe((state) => {
      if (state.openFiles.length > 0) {
        unsubscribe()
        attach()
      }
    })
    return () => {
      disposed = true
      unsubscribe()
      cleanup?.()
    }
  }, [])
}
