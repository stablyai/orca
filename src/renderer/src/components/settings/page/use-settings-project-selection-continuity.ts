import { useEffect, useRef } from 'react'
import type { SettingsStoreModel } from './use-settings-store-model'

export function useSettingsProjectSelectionContinuity({
  activeSectionId,
  settingsProjectList,
  settingsNavigationTarget,
  setActiveSectionId
}: Pick<
  SettingsStoreModel,
  'activeSectionId' | 'settingsProjectList' | 'settingsNavigationTarget' | 'setActiveSectionId'
>): void {
  const activeProjectRef = useRef<{ sectionId: string; selectionKey: string } | null>(null)
  useEffect(() => {
    const project = settingsProjectList.find(
      (entry) => `repo-${entry.representativeRepoId}` === activeSectionId
    )
    if (project) {
      activeProjectRef.current = { sectionId: activeSectionId, selectionKey: project.selectionKey }
      return
    }
    // If the representative was removed, keep the page on its surviving checkouts.
    const previous = activeProjectRef.current
    if (previous?.sectionId === activeSectionId && !settingsNavigationTarget) {
      const surviving = settingsProjectList.find(
        (entry) => entry.selectionKey === previous.selectionKey
      )
      if (surviving) {
        setActiveSectionId(`repo-${surviving.representativeRepoId}`)
      }
    }
  }, [activeSectionId, setActiveSectionId, settingsNavigationTarget, settingsProjectList])
}
