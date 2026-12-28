import { useRef, useCallback, useLayoutEffect, useState } from 'react'
import { useBottomDrawerFollowUp } from '../../components/bottom-drawer/use-bottom-drawer-follow-up'
import type { RouteAndItemStateModel } from '../screen-state/use-mobile-tasks-route-and-item-state'
import { useProjectRowCommentDraft, useTaskCommentDraft } from '../item-detail/task-draft-rows'
import type {
  GitHubProjectPartialFailure,
  GitHubProjectSettings,
  GitHubProjectSummary,
  GitHubProjectViewSummary
} from './github-project-reference'
import type { GitHubProjectIdentity as GitHubProjectRef } from '../../../../src/shared/github/projects/project-identity'
import type { PersistedTrustedOrcaHooks } from '../../../../src/shared/workspace-setup/orca-yaml-hook-types'
import type {
  DetailPayload,
  GitHubAssignableUser,
  GitHubDetailPayload,
  LinearState
} from '../mobile-tasks-provider-detail-types'
import {
  EMPTY_GITHUB_PROJECT_SETTINGS,
  type ProjectSortOverride
} from '../task-list/mobile-tasks-options'
import type {
  GitHubIssueType,
  GitHubProjectRow,
  GitHubProjectTable,
  RuntimeTaskSettings
} from '../mobile-tasks-view-state-types'
import type { ProjectRepoNotInOrcaPrompt, TaskItem } from '../mobile-tasks-project-workspace-types'

export function useMobileTasksWorkspaceAndProjectState(model: RouteAndItemStateModel) {
  const [linearStatusPickerItem, setLinearStatusPickerItem] = useState<Extract<
    TaskItem,
    { provider: 'linear' }
  > | null>(null)
  const { mutatingStatus, tryBeginMutation } = useMobileTasksMutation()
  const [linearStates, setLinearStates] = useState<LinearState[]>([])
  const [linearStatesLoading, setLinearStatesLoading] = useState(false)
  const [linearStatesError, setLinearStatesError] = useState('')
  const [linearCommentDraft, setLinearCommentDraft] = useTaskCommentDraft(
    model.actionItem?.provider === 'linear' ? model.actionItem : null
  )
  const [linearSubIssueTitle, setLinearSubIssueTitle] = useState('')
  const [taskStateHydrated, setTaskStateHydrated] = useState(false)
  const [runtimeTaskSettings, setRuntimeTaskSettings] = useState<RuntimeTaskSettings>({})
  const [trustedOrcaHooks, setTrustedOrcaHooks] = useState<PersistedTrustedOrcaHooks>({})
  const [githubProjectSettings, setGithubProjectSettings] = useState<GitHubProjectSettings>(
    EMPTY_GITHUB_PROJECT_SETTINGS
  )
  const [githubProjects, setGithubProjects] = useState<GitHubProjectSummary[]>([])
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
  const [projectRowItem, setProjectRowItem] = useState<GitHubProjectRow | null>(null)
  const [projectRowDetail, setProjectRowDetail] = useState<DetailPayload | null>(null)
  const [projectRowDetailLoading, setProjectRowDetailLoading] = useState(false)
  const [projectRowDetailError, setProjectRowDetailError] = useState('')
  const [projectRowDetailRefreshSeq, setProjectRowDetailRefreshSeq] = useState(0)
  const [projectTitleDraft, setProjectTitleDraft] = useState('')
  const [projectBodyDraft, setProjectBodyDraft] = useState('')
  const [projectCommentDraft, setProjectCommentDraft] = useProjectRowCommentDraft(projectRowItem)
  const [projectEditingCommentId, setProjectEditingCommentId] = useState<string | null>(null)
  const [projectEditingCommentDraft, setProjectEditingCommentDraft] = useState('')
  const [projectReviewersDraft, setProjectReviewersDraft] = useState('')
  const [projectFieldDrafts, setProjectFieldDrafts] = useState<Record<string, string>>({})
  const [projectAvailableLabels, setProjectAvailableLabels] = useState<string[]>([])
  const [projectLabelsLoading, setProjectLabelsLoading] = useState(false)
  const [projectLabelsError, setProjectLabelsError] = useState('')
  const [projectAssignableUsers, setProjectAssignableUsers] = useState<GitHubAssignableUser[]>([])
  const [projectAssignableUsersLoading, setProjectAssignableUsersLoading] = useState(false)
  const [projectAssignableUsersError, setProjectAssignableUsersError] = useState('')
  const [projectIssueTypes, setProjectIssueTypes] = useState<GitHubIssueType[]>([])
  const [projectIssueTypesLoading, setProjectIssueTypesLoading] = useState(false)
  const [projectIssueTypesError, setProjectIssueTypesError] = useState('')
  const [projectMutating, setProjectMutating] = useState(false)
  const [projectRepoNotInOrca, setProjectRepoNotInOrca] =
    useState<ProjectRepoNotInOrcaPrompt | null>(null)
  const openProjectRowId = useRef<string | null>(null)
  const leftProjectRowError = useRef('')
  const { setError } = model
  const projectRowId = projectRowItem?.id ?? null
  useLayoutEffect(() => {
    openProjectRowId.current = projectRowId
    const left = leftProjectRowError.current
    if (projectRowId && left) {
      leftProjectRowError.current = ''
      setError((current) => (current === left ? '' : current))
    }
  }, [projectRowId, setError])
  const isProjectRowOpen = useCallback(
    (row: GitHubProjectRow) => openProjectRowId.current === row.id,
    []
  )
  const reportProjectRowError = useCallback(
    (row: GitHubProjectRow, message: string) => {
      if (isProjectRowOpen(row)) {
        setProjectRowDetailError(message)
        return
      }
      // The row was left, so the list names it; opening a row clears this again.
      const rowName = row.content.number === null ? row.content.title : `#${row.content.number}`
      leftProjectRowError.current = `${rowName}: ${message}`
      setError(leftProjectRowError.current)
    },
    [isProjectRowOpen, setError]
  )
  const patchOpenProjectRowDetail = useCallback(
    (row: GitHubProjectRow, patch: (detail: GitHubDetailPayload) => GitHubDetailPayload) => {
      if (isProjectRowOpen(row)) {
        setProjectRowDetail((current) =>
          current?.provider === 'github' ? patch(current) : current
        )
      }
    },
    [isProjectRowOpen]
  )
  const projectRowHandoff = useBottomDrawerFollowUp(() => setProjectRowItem(null))

  return {
    ...model,
    projectRowHandoff,
    linearStatusPickerItem,
    setLinearStatusPickerItem,
    mutatingStatus,
    tryBeginMutation,
    linearStates,
    setLinearStates,
    linearStatesLoading,
    setLinearStatesLoading,
    linearStatesError,
    setLinearStatesError,
    linearCommentDraft,
    setLinearCommentDraft,
    linearSubIssueTitle,
    setLinearSubIssueTitle,
    taskStateHydrated,
    setTaskStateHydrated,
    runtimeTaskSettings,
    setRuntimeTaskSettings,
    trustedOrcaHooks,
    setTrustedOrcaHooks,
    githubProjectSettings,
    setGithubProjectSettings,
    githubProjects,
    setGithubProjects,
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
    setPendingGitHubProjectViewSelection,
    projectRowItem,
    setProjectRowItem,
    isProjectRowOpen,
    reportProjectRowError,
    patchOpenProjectRowDetail,
    projectRowDetail,
    setProjectRowDetail,
    projectRowDetailLoading,
    setProjectRowDetailLoading,
    projectRowDetailError,
    setProjectRowDetailError,
    projectRowDetailRefreshSeq,
    setProjectRowDetailRefreshSeq,
    projectTitleDraft,
    setProjectTitleDraft,
    projectBodyDraft,
    setProjectBodyDraft,
    projectCommentDraft,
    setProjectCommentDraft,
    projectEditingCommentId,
    setProjectEditingCommentId,
    projectEditingCommentDraft,
    setProjectEditingCommentDraft,
    projectReviewersDraft,
    setProjectReviewersDraft,
    projectFieldDrafts,
    setProjectFieldDrafts,
    projectAvailableLabels,
    setProjectAvailableLabels,
    projectLabelsLoading,
    setProjectLabelsLoading,
    projectLabelsError,
    setProjectLabelsError,
    projectAssignableUsers,
    setProjectAssignableUsers,
    projectAssignableUsersLoading,
    setProjectAssignableUsersLoading,
    projectAssignableUsersError,
    setProjectAssignableUsersError,
    projectIssueTypes,
    setProjectIssueTypes,
    projectIssueTypesLoading,
    setProjectIssueTypesLoading,
    projectIssueTypesError,
    setProjectIssueTypesError,
    projectMutating,
    setProjectMutating,
    projectRepoNotInOrca,
    setProjectRepoNotInOrca
  }
}

export type WorkspaceAndProjectStateModel = ReturnType<
  typeof useMobileTasksWorkspaceAndProjectState
>

export function useMobileTasksMutation() {
  const inFlight = useRef(false)
  const [mutatingStatus, setMutatingStatus] = useState(false)
  const tryBeginMutation = useCallback(() => {
    if (inFlight.current) {
      return null
    }
    inFlight.current = true
    setMutatingStatus(true)
    let finished = false
    return () => {
      if (finished) {
        return
      }
      finished = true
      inFlight.current = false
      setMutatingStatus(false)
    }
  }, [])
  return { mutatingStatus, tryBeginMutation }
}
