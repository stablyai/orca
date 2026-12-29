import { useRef, useCallback, useLayoutEffect, useState } from 'react'
import { useBottomDrawerFollowUp } from '../../components/bottom-drawer/use-bottom-drawer-follow-up'
import type { RouteAndItemStateModel } from '../screen-state/use-mobile-tasks-route-and-item-state'
import { useTaskCommentDraft } from '../item-detail/task-draft-rows'
import type { PersistedTrustedOrcaHooks } from '../../../../src/shared/workspace-setup/orca-yaml-hook-types'
import type {
  DetailPayload,
  GitHubDetailPayload,
  LinearState
} from '../mobile-tasks-provider-detail-types'
import type { GitHubProjectRow, RuntimeTaskSettings } from '../mobile-tasks-view-state-types'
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
  const [projectRowItem, setProjectRowItem] = useState<GitHubProjectRow | null>(null)
  const [projectRowDetail, setProjectRowDetail] = useState<DetailPayload | null>(null)
  const [projectRowDetailLoading, setProjectRowDetailLoading] = useState(false)
  const [projectRowDetailError, setProjectRowDetailError] = useState('')
  const [projectRowDetailRefreshSeq, setProjectRowDetailRefreshSeq] = useState(0)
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
