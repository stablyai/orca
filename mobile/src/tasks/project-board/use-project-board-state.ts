import { useCallback, useState } from 'react'
import type { GitHubProjectIdentity as GitHubProjectRef } from '../../../../src/shared/github/projects/project-identity'
import type { HostedItemState } from '../item-detail/mobile-tasks-item-mapping'
import type { ActionableTaskItem } from '../mobile-tasks-project-workspace-types'
import type { GitHubProjectTable } from '../mobile-tasks-view-state-types'
import {
  EMPTY_GITHUB_PROJECT_SETTINGS,
  type ProjectSortOverride
} from '../task-list/mobile-tasks-options'
import type {
  GitHubProjectPartialFailure,
  GitHubProjectSettings,
  GitHubProjectSummary,
  GitHubProjectViewSummary
} from './github-project-reference'
import { withProjectItemState } from './project-row-task'

/** The board's project, view and table, and its pickers. Apart from `useProjectBoard`, as hydration sets it first. */
export function useProjectBoardState(hostId: string) {
  const [githubProjectSettings, setGithubProjectSettings] = useState<GitHubProjectSettings>(
    EMPTY_GITHUB_PROJECT_SETTINGS
  )
  const [githubProjects, setGithubProjects] = useState<GitHubProjectSummary[]>([])
  const [githubProjectsLoad, setGithubProjectsLoad] = useState<
    'idle' | 'loading' | { error: string }
  >('idle')
  const [githubProjectViews, setGithubProjectViews] = useState<GitHubProjectViewSummary[]>([])
  const [githubProjectTable, setGithubProjectTable] = useState<GitHubProjectTable | null>(null)
  const [githubProjectError, setGithubProjectError] = useState('')
  const [githubProjectPartialFailures, setGithubProjectPartialFailures] = useState<
    GitHubProjectPartialFailure[]
  >([])
  const [githubProjectSearch, setGithubProjectSearch] = useState('')
  const [githubProjectPickerSearch, setGithubProjectPickerSearch] = useState('')
  const [githubProjectPasteInput, setGithubProjectPasteInput] = useState('')
  const [githubProjectPasteError, setGithubProjectPasteError] = useState('')
  const [githubProjectPasteBusy, setGithubProjectPasteBusy] = useState(false)
  const [appliedGithubProjectSearch, setAppliedGithubProjectSearch] = useState<string | undefined>(
    undefined
  )
  const [githubProjectSortOverride, setGithubProjectSortOverride] =
    useState<ProjectSortOverride | null>(null)
  const [githubProjectHiddenFieldIdsByView, setGithubProjectHiddenFieldIdsByView] = useState<
    Record<string, string[]>
  >({})
  const [collapsedGitHubProjectGroups, setCollapsedGitHubProjectGroups] = useState<Set<string>>(
    () => new Set()
  )
  const [showGitHubProjectPicker, setShowGitHubProjectPicker] = useState(false)
  const [showGitHubProjectViewPicker, setShowGitHubProjectViewPicker] = useState(false)
  // The project being picked keeps its own views, so cancelling leaves the active project's list intact.
  const [pendingGitHubProjectViewSelection, setPendingGitHubProjectViewSelection] = useState<{
    project: GitHubProjectRef
    views: GitHubProjectViewSummary[]
    activeLookupKey?: string
  } | null>(null)
  const closeBoardPickers = useCallback(() => {
    setShowGitHubProjectPicker(false)
    setShowGitHubProjectViewPicker(false)
    setPendingGitHubProjectViewSelection(null)
  }, [])

  const setProjectItemState = useCallback(
    (item: ActionableTaskItem, state: HostedItemState) =>
      setGithubProjectTable((table) => table && withProjectItemState(table, item, state)),
    []
  )

  const [boardHostId, setBoardHostId] = useState(hostId)
  if (boardHostId !== hostId) {
    setBoardHostId(hostId)
    setGithubProjects([])
    setGithubProjectsLoad('idle')
    setGithubProjectPartialFailures([])
    setGithubProjectViews([])
    setGithubProjectTable(null)
    setGithubProjectHiddenFieldIdsByView({})
    setGithubProjectError('')
    setGithubProjectSearch('')
    setGithubProjectPickerSearch('')
    setAppliedGithubProjectSearch(undefined)
    setGithubProjectSortOverride(null)
    setCollapsedGitHubProjectGroups(new Set())
  }

  return {
    closeBoardPickers,
    githubProjectSettings,
    setGithubProjectSettings,
    githubProjects,
    setGithubProjects,
    githubProjectsLoad,
    setGithubProjectsLoad,
    githubProjectViews,
    setGithubProjectViews,
    githubProjectTable,
    setGithubProjectTable,
    setProjectItemState,
    githubProjectError,
    setGithubProjectError,
    githubProjectPartialFailures,
    setGithubProjectPartialFailures,
    githubProjectSearch,
    setGithubProjectSearch,
    githubProjectPickerSearch,
    setGithubProjectPickerSearch,
    githubProjectPasteInput,
    setGithubProjectPasteInput,
    githubProjectPasteError,
    setGithubProjectPasteError,
    githubProjectPasteBusy,
    setGithubProjectPasteBusy,
    appliedGithubProjectSearch,
    setAppliedGithubProjectSearch,
    githubProjectSortOverride,
    setGithubProjectSortOverride,
    githubProjectHiddenFieldIdsByView,
    setGithubProjectHiddenFieldIdsByView,
    collapsedGitHubProjectGroups,
    setCollapsedGitHubProjectGroups,
    showGitHubProjectPicker,
    setShowGitHubProjectPicker,
    showGitHubProjectViewPicker,
    setShowGitHubProjectViewPicker,
    pendingGitHubProjectViewSelection,
    setPendingGitHubProjectViewSelection
  }
}

export type ProjectBoardState = ReturnType<typeof useProjectBoardState>
