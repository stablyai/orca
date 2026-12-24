import { useState } from 'react'
import type { TaskPageData } from '@/store/slices/ui/ui-slice-contract-core'
import { useAppStoreKey } from '@/store/use-app-store-keys'

/** The mounted page only reads the requested repository once, so a later open from another view applies its own. */
export function useTaskPageReentryRepoRequest(
  pageData: TaskPageData,
  requestedSelection: ReadonlySet<string>,
  setRepoSelection: (selection: ReadonlySet<string>) => void
): void {
  const isTasksActive = useAppStoreKey('activeView') === 'tasks'
  const [wasTasksActive, setWasTasksActive] = useState(isTasksActive)
  const [shownPageData, setShownPageData] = useState(pageData)
  if (isTasksActive && shownPageData !== pageData) {
    setShownPageData(pageData)
    if (!wasTasksActive && pageData.preselectedRepoId) {
      setRepoSelection(requestedSelection)
    }
  }
  if (wasTasksActive !== isTasksActive) {
    setWasTasksActive(isTasksActive)
  }
}
