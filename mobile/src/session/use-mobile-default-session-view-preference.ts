import { useCallback, useEffect, useRef, useState } from 'react'
import { subscribeMirroredKey } from '../storage/mirrored-storage-keys'
import {
  DEFAULT_SESSION_VIEW,
  DEFAULT_SESSION_VIEW_KEY,
  NEW_AGENT_SURFACE_KEY,
  loadSettingsDefaultSessionView,
  saveSettingsDefaultSessionView,
  type MobileSessionView
} from '../storage/session-view-preferences'

export type MobileDefaultSessionViewPreference = {
  defaultView: MobileSessionView
  setDefaultView: (view: MobileSessionView) => void
}

/** Owns the optimistic Settings value while keeping AsyncStorage writes ordered. */
export function useMobileDefaultSessionViewPreference(): MobileDefaultSessionViewPreference {
  const [defaultView, setDefaultViewState] = useState<MobileSessionView>(DEFAULT_SESSION_VIEW)
  const mutationRevisionRef = useRef(0)

  const refresh = useCallback(() => {
    const revision = ++mutationRevisionRef.current
    void loadSettingsDefaultSessionView().then((view) => {
      if (mutationRevisionRef.current === revision) {
        setDefaultViewState(view)
      }
    })
  }, [])

  useEffect(() => {
    const stopSurface = subscribeMirroredKey(NEW_AGENT_SURFACE_KEY, refresh)
    const stopView = subscribeMirroredKey(DEFAULT_SESSION_VIEW_KEY, refresh)
    refresh()
    return () => {
      mutationRevisionRef.current++
      stopSurface()
      stopView()
    }
  }, [refresh])

  const setDefaultView = useCallback(
    (view: MobileSessionView) => {
      const revision = ++mutationRevisionRef.current
      setDefaultViewState(view)
      void saveSettingsDefaultSessionView(view).catch(() => {
        if (mutationRevisionRef.current === revision) {
          refresh()
        }
      })
    },
    [refresh]
  )

  return { defaultView, setDefaultView }
}
