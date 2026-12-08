import { useEffect, useRef } from 'react'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'

/** Records each Settings pane in the app's Back/Forward history and applies a replayed pane. */
export function useSettingsHistory(
  activeSectionId: string,
  selectSection: (sectionId: string) => Promise<boolean>,
  visibleNavSections: readonly { id: string }[]
): void {
  const request = useAppStoreKey('settingsHistorySectionRequest')
  const activeSectionIdRef = useRef(activeSectionId)
  const requestRef = useRef(request)
  const selectSectionRef = useRef(selectSection)
  const visibleNavSectionsRef = useRef(visibleNavSections)
  // The section a Back/Forward replay is switching to, until activeSectionId settles.
  const replaySectionRef = useRef<string | null>(null)
  // Why: capture on mount before useSettingsPageEffects clears settingsNavigationTarget; keep the
  // skipped section id so React.StrictMode's second mount pass still skips it.
  const initialTargetPane = useAppStoreKey('settingsNavigationTarget', (t) => t?.pane ?? null)
  const skipInitialSectionRef = useRef<string | null>(
    initialTargetPane !== null && initialTargetPane !== activeSectionId ? activeSectionId : null
  )

  useEffect(() => {
    activeSectionIdRef.current = activeSectionId
    requestRef.current = request
    selectSectionRef.current = selectSection
    visibleNavSectionsRef.current = visibleNavSections
  })

  useEffect(() => {
    if (request === null) {
      return
    }
    useAppStore.setState({ settingsHistorySectionRequest: null })
    if (request === activeSectionIdRef.current && replaySectionRef.current === null) {
      return
    }
    replaySectionRef.current = request
    const settle = (selected: boolean): void => {
      // Why: a refused or no-op switch never changes activeSectionId, which would stop recording later panes.
      if (
        replaySectionRef.current === request &&
        (!selected || activeSectionIdRef.current === request)
      ) {
        replaySectionRef.current = null
      }
    }
    void selectSectionRef.current(request).then(settle, () => settle(false))
  }, [request])

  useEffect(() => {
    if (skipInitialSectionRef.current !== null) {
      if (activeSectionId === skipInitialSectionRef.current) {
        return
      }
      skipInitialSectionRef.current = null
    }
    const state = useAppStore.getState()
    if (
      requestRef.current !== null ||
      state.settingsHistorySectionRequest !== null ||
      state.isNavigatingHistory
    ) {
      return
    }
    if (replaySectionRef.current !== null) {
      // Why: ignore stale/replayed section updates until the requested section settles so forward history isn't truncated.
      if (activeSectionId === replaySectionRef.current) {
        const sections = visibleNavSectionsRef.current
        // Why: a removed pane falls back next render; that switch is part of the replay, not a new visit.
        replaySectionRef.current = sections.some((section) => section.id === activeSectionId)
          ? null
          : (sections.at(0)?.id ?? null)
      }
      return
    }
    state.recordViewVisit({ kind: 'settings', sectionId: activeSectionId })
  }, [activeSectionId])
}
