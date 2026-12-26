import { useRef, useCallback, useLayoutEffect, useState } from 'react'
import { useBottomDrawerFollowUp } from '../../components/bottom-drawer/use-bottom-drawer-follow-up'
import type { RouteAndItemStateModel } from '../screen-state/use-mobile-tasks-route-and-item-state'
import type { WorkspaceSshRecord } from '../../new-workspace/creation/workspace-ssh-gate'
import { useProjectRowCommentDraft, useTaskCommentDraft } from '../item-detail/task-draft-rows'
import type { BaseRefSearchResult } from '../../../../src/shared/repository/repo-types'
import type {
  GitHubProjectPartialFailure,
  GitHubProjectSettings,
  GitHubProjectSummary,
  GitHubProjectViewSummary
} from './github-project-reference'
import type { GitHubProjectIdentity as GitHubProjectRef } from '../../../../src/shared/github/projects/project-identity'
import type { PersistedTrustedOrcaHooks } from '../../../../src/shared/workspace-setup/orca-yaml-hook-types'
import type { SparsePreset } from '../../../../src/shared/worktree/create-types'
import type { WorkspaceAgentChoice } from '../../new-workspace/creation/workspace-agent-selection'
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
import type {
  OrcaYamlTrustPrompt,
  ProjectRepoNotInOrcaPrompt,
  SetupPrompt,
  TaskItem,
  WorkspaceCreateDraft,
  WorkspaceSparseDraft
} from '../mobile-tasks-project-workspace-types'

export function useMobileTasksWorkspaceAndProjectState(model: RouteAndItemStateModel) {
  // Jira/Linear issues have no repo; ask for a target instead of choosing the first.
  const [workspaceRepoPickerItem, setWorkspaceRepoPickerItem] = useState<Extract<
    TaskItem,
    { provider: 'linear' | 'jira' }
  > | null>(null)
  const [workspaceCreateDraft, setWorkspaceCreateDraft] = useState<WorkspaceCreateDraft | null>(
    null
  )
  const [workspaceNameDraft, setWorkspaceNameDraft] = useState('')
  const [workspaceLastAutoName, setWorkspaceLastAutoName] = useState('')
  const [workspaceBranchAutoName, setWorkspaceBranchAutoName] = useState('')
  const [workspaceBranchNameOverride, setWorkspaceBranchNameOverride] = useState<
    string | undefined
  >(undefined)
  const [workspaceBaseBranch, setWorkspaceBaseBranch] = useState<BaseRefSearchResult | null>(null)
  const [workspaceBaseBranchQuery, setWorkspaceBaseBranchQuery] = useState('')
  const [workspaceBaseBranchResults, setWorkspaceBaseBranchResults] = useState<
    BaseRefSearchResult[]
  >([])
  const [workspaceBaseBranchLoading, setWorkspaceBaseBranchLoading] = useState(false)
  const [workspaceBaseBranchError, setWorkspaceBaseBranchError] = useState('')
  const [workspaceSparsePresets, setWorkspaceSparsePresets] = useState<SparsePreset[]>([])
  const [workspaceSparsePresetsLoading, setWorkspaceSparsePresetsLoading] = useState(false)
  const [workspaceSparsePresetsLoaded, setWorkspaceSparsePresetsLoaded] = useState(false)
  const [_workspaceSparsePresetsError, setWorkspaceSparsePresetsError] = useState('')
  const [workspaceSparseReloadKey, setWorkspaceSparseReloadKey] = useState(0)
  const [workspaceSparsePresetId, setWorkspaceSparsePresetId] = useState<string | null>(null)
  const [workspaceSparseDraft, setWorkspaceSparseDraft] = useState<WorkspaceSparseDraft | null>(
    null
  )
  const [workspaceSparseSaving, setWorkspaceSparseSaving] = useState(false)
  const [workspaceAgent, setWorkspaceAgent] = useState<WorkspaceAgentChoice | null>(null)
  const [workspaceAgentOverridden, setWorkspaceAgentOverridden] = useState(false)
  const [workspaceDetectedAgentIds, setWorkspaceDetectedAgentIds] = useState<Set<string> | null>(
    null
  )
  const [workspaceSshState, setWorkspaceSshState] = useState<WorkspaceSshRecord | null>(null)
  const [workspaceSshConnecting, setWorkspaceSshConnecting] = useState(false)
  const [showWorkspaceAgentPicker, setShowWorkspaceAgentPicker] = useState(false)
  const [showWorkspaceCreateRepoPicker, setShowWorkspaceCreateRepoPicker] = useState(false)
  const [showWorkspaceAdvanced, setShowWorkspaceAdvanced] = useState(false)
  const [showWorkspaceBaseBranchPicker, setShowWorkspaceBaseBranchPicker] = useState(false)
  const [showWorkspaceSparsePicker, setShowWorkspaceSparsePicker] = useState(false)
  const [linearStatusPickerItem, setLinearStatusPickerItem] = useState<Extract<
    TaskItem,
    { provider: 'linear' }
  > | null>(null)
  const [setupPrompt, setSetupPrompt] = useState<SetupPrompt | null>(null)
  const [creatingKey, setCreatingKey] = useState<string | null>(null)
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
  const [orcaYamlTrustPrompt, setOrcaYamlTrustPrompt] = useState<OrcaYamlTrustPrompt | null>(null)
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
  const repoPickerHandoff = useBottomDrawerFollowUp(() => setWorkspaceRepoPickerItem(null))

  return {
    ...model,
    projectRowHandoff,
    repoPickerHandoff,
    workspaceRepoPickerItem,
    setWorkspaceRepoPickerItem,
    workspaceCreateDraft,
    setWorkspaceCreateDraft,
    workspaceNameDraft,
    setWorkspaceNameDraft,
    workspaceLastAutoName,
    setWorkspaceLastAutoName,
    workspaceBranchAutoName,
    setWorkspaceBranchAutoName,
    workspaceBranchNameOverride,
    setWorkspaceBranchNameOverride,
    workspaceBaseBranch,
    setWorkspaceBaseBranch,
    workspaceBaseBranchQuery,
    setWorkspaceBaseBranchQuery,
    workspaceBaseBranchResults,
    setWorkspaceBaseBranchResults,
    workspaceBaseBranchLoading,
    setWorkspaceBaseBranchLoading,
    workspaceBaseBranchError,
    setWorkspaceBaseBranchError,
    workspaceSparsePresets,
    setWorkspaceSparsePresets,
    workspaceSparsePresetsLoading,
    setWorkspaceSparsePresetsLoading,
    workspaceSparsePresetsLoaded,
    setWorkspaceSparsePresetsLoaded,
    _workspaceSparsePresetsError,
    setWorkspaceSparsePresetsError,
    workspaceSparseReloadKey,
    setWorkspaceSparseReloadKey,
    workspaceSparsePresetId,
    setWorkspaceSparsePresetId,
    workspaceSparseDraft,
    setWorkspaceSparseDraft,
    workspaceSparseSaving,
    setWorkspaceSparseSaving,
    workspaceAgent,
    setWorkspaceAgent,
    workspaceAgentOverridden,
    setWorkspaceAgentOverridden,
    workspaceDetectedAgentIds,
    setWorkspaceDetectedAgentIds,
    workspaceSshState,
    setWorkspaceSshState,
    workspaceSshConnecting,
    setWorkspaceSshConnecting,
    showWorkspaceAgentPicker,
    setShowWorkspaceAgentPicker,
    showWorkspaceCreateRepoPicker,
    setShowWorkspaceCreateRepoPicker,
    showWorkspaceAdvanced,
    setShowWorkspaceAdvanced,
    showWorkspaceBaseBranchPicker,
    setShowWorkspaceBaseBranchPicker,
    showWorkspaceSparsePicker,
    setShowWorkspaceSparsePicker,
    linearStatusPickerItem,
    setLinearStatusPickerItem,
    setupPrompt,
    setSetupPrompt,
    // A created workspace's review, including its approved run, keeps its item busy until it settles.
    creatingKey:
      creatingKey ?? (orcaYamlTrustPrompt?.created ? orcaYamlTrustPrompt.request.item.key : null),
    setCreatingKey,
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
    orcaYamlTrustPrompt,
    setOrcaYamlTrustPrompt,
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
