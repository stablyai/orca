import { useCallback, useState } from 'react'
import type { ProjectRepoNotInOrcaPrompt } from '../mobile-tasks-project-workspace-types'
import type { GitHubProjectRow } from '../mobile-tasks-view-state-types'

/** The open draft of the board, and the "Not in Orca" prompt a row can lead to. */
export function useOpenProjectRow() {
  const [projectRowItem, setProjectRowItem] = useState<GitHubProjectRow | null>(null)
  const [projectRepoNotInOrca, setProjectRepoNotInOrca] =
    useState<ProjectRepoNotInOrcaPrompt | null>(null)
  const closeProjectRow = useCallback(() => setProjectRowItem(null), [])
  return {
    projectRowItem,
    setProjectRowItem,
    closeProjectRow,
    projectRepoNotInOrca,
    setProjectRepoNotInOrca
  }
}

export type OpenProjectRow = ReturnType<typeof useOpenProjectRow>
