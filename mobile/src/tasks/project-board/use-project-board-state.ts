import { useCallback, useState } from 'react'
import type { GitHubProjectIdentity as GitHubProjectRef } from '../../../../src/shared/github/projects/project-identity'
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

/** The board's project, view and table, and its pickers. Apart from `useProjectBoard`, as hydration sets it first. */
export function useProjectBoardState() {
  const [githubProjectSettings, setGithubProjectSettings] = useState<GitHubProjectSettings>(
    EMPTY_GITHUB_PROJECT_SETTINGS
  )
  const [githubProjects, setGithubProjects] = useState<GitHubProjectSummary[]>([])
  const [githubProjectsLoad, setGithubProjectsLoad] = useState<'idle' | 'loading' | 'failed'>(
    'idle'
  )
  const [githubProjectViews, setGithubProjectViews] = useState<GitHubProjectViewSummary[]>([])
  const [githubProjectTable, setGithubProjectTable] = useState<GitHubProjectTable | null>(null)
  const [githubProjectLoading, setGithubProjectLoading] = useState(false)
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
  } | null>(null)
  const closeBoardPickers = useCallback(() => {
    setShowGitHubProjectPicker(false)
    setShowGitHubProjectViewPicker(false)
    setPendingGitHubProjectViewSelection(null)
  }, [])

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
    githubProjectLoading,
    setGithubProjectLoading,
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
