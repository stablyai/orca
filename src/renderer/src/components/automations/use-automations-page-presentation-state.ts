import { capturedAutomationOwner } from './hosts/automation-captured-owner'
import { useCallback, useEffect, useMemo } from 'react'
import {
  getRepoExecutionHostId,
  parseExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { getHostDisplayLabelOverrides } from '../../../../shared/execution-host/host-setting-overrides'
import type { Repo } from '../../../../shared/repository/repo-types'
import { getAutomationTargetAvailability } from './hosts/automation-target-availability'
import {
  resolveAutomationTargetAbsenceStatus,
  type AutomationTargetAbsenceContext
} from './authoring/automation-workspace-availability'
import type { AutomationsPageDestinationState } from './authoring/use-automations-page-destination-state'
import type { AutomationsPageDestinationFormState } from './authoring/use-automations-page-destination-form'
import type { AutomationsPageListState } from './listing/use-automations-page-list-state'
import type { AutomationsPageLocalState } from './use-automations-page-local-state'
import type { AutomationsPageStoreState } from './use-automations-page-store-state'
import { useTranslate } from '../../i18n/use-translate'
import { translateLocalExecutionHostLabel } from '../../runtime/hosts/display/execution-host-label'
import {
  selectDetectedWorktreesByRepo,
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'

/** Display labels and action availability derived from the selected host row. */
export function useAutomationsPagePresentationState({
  store,
  local,
  list,
  destination,
  destinationForm
}: {
  store: AutomationsPageStoreState
  local: AutomationsPageLocalState
  list: AutomationsPageListState
  destination: AutomationsPageDestinationState
  destinationForm: AutomationsPageDestinationFormState
}) {
  const t = useTranslate()
  const {
    repos,
    projectGroups,
    projectHostSetups,
    worktreeCatalogAuthorityByRepoHost,
    repoCatalogByHost,
    folderWorkspaceCatalogByHost,
    startupWorktreeRefreshCompleted,
    sshConnectionStates,
    sshStateByEnvironment,
    runtimeStatusByEnvironmentId,
    sshTargetLabels,
    runtimeEnvironments,
    removedRuntimeEnvironmentIds,
    settings,
    repoForRow,
    worktreeForRow
  } = store
  const worktreesByRepo = selectWorktreesByRepo(store)
  const detectedWorktreesByRepo = selectDetectedWorktreesByRepo(store)
  const folderWorkspaces = selectFolderWorkspaces(store)
  const { editingAutomationId, draftAtOpen, draft, activePaneTab, setActivePaneTab } = local
  const { selected, selectedRow } = list
  const { automationHostTargetFor } = destination
  const selectedRepo = selectedRow ? (repoForRow(selectedRow) ?? null) : null
  const selectedWorktree =
    selectedRow && selected?.workspaceId
      ? (worktreeForRow(selectedRow, selectedRepo ?? undefined) ?? null)
      : null
  const selectedRunNowAvailability = selectedRow
    ? getAutomationTargetAvailability(
        {
          automation: selectedRow.automation,
          capturedOwner: capturedAutomationOwner(list.capturedAutomationOwners, selectedRow.key),
          repo: selectedRepo,
          workspace: selectedWorktree,
          projectHostSetups,
          sshConnectionStates,
          sshStateByEnvironment,
          runtimeStatusByEnvironmentId,
          automationHostTarget: automationHostTargetFor(selectedRow)
        },
        t
      )
    : null
  const targetAbsenceContext = useMemo<AutomationTargetAbsenceContext>(
    () => ({
      catalogState: {
        repos,
        projectGroups,
        folderWorkspaces,
        worktreesByRepo,
        detectedWorktreesByRepo,
        worktreeCatalogAuthorityByRepoHost,
        sshConnectionStates,
        runtimeEnvironments,
        removedRuntimeEnvironmentIds,
        repoCatalogByHost,
        folderWorkspaceCatalogByHost
      },
      runtimeStatusByEnvironmentId,
      failedAuthorityKeys: local.failedAuthorityKeys,
      startupWorktreeRefreshCompleted,
      isLoadingList: local.isLoading
    }),
    [
      detectedWorktreesByRepo,
      folderWorkspaceCatalogByHost,
      folderWorkspaces,
      local.failedAuthorityKeys,
      local.isLoading,
      projectGroups,
      removedRuntimeEnvironmentIds,
      repoCatalogByHost,
      repos,
      runtimeEnvironments,
      runtimeStatusByEnvironmentId,
      sshConnectionStates,
      startupWorktreeRefreshCompleted,
      worktreeCatalogAuthorityByRepoHost,
      worktreesByRepo
    ]
  )
  const selectedTargetAbsenceStatus = selected
    ? resolveAutomationTargetAbsenceStatus({
        automation: selected,
        availability: selectedRunNowAvailability,
        repo: selectedRepo,
        authority: selectedRow?.catalogRef?.authority,
        context: targetAbsenceContext
      })
    : { kind: 'available' as const }
  const canSaveDraft =
    editingAutomationId === null ||
    !draftAtOpen ||
    local.targetEdited ||
    JSON.stringify(draft) !== JSON.stringify(draftAtOpen) ||
    (editingAutomationId !== null &&
      local.editingHostStableKey !== destination.rowRecoveryHost(local.editingRowKey)?.stableKey)
  const getAutomationRepoHostLabel = useCallback(
    (repo: Repo): string => {
      const hostId = getRepoExecutionHostId(repo)
      const parsed = parseExecutionHostId(hostId)
      if (parsed?.kind === 'ssh') {
        return sshTargetLabels.get(parsed.targetId) ?? parsed.targetId
      }
      if (parsed?.kind === 'runtime') {
        return (
          runtimeEnvironments.find((environment) => environment.id === parsed.environmentId)
            ?.name ?? parsed.environmentId
        )
      }
      return translateLocalExecutionHostLabel(undefined, t)
    },
    [runtimeEnvironments, sshTargetLabels, t]
  )
  const hostLabelOverrides = useMemo(() => getHostDisplayLabelOverrides(settings), [settings])
  const hostLabelById = useMemo(() => {
    const labels = new Map<string, string>([
      ['local', translateLocalExecutionHostLabel(undefined, t)]
    ])
    for (const [targetId, label] of sshTargetLabels) {
      labels.set(`ssh:${encodeURIComponent(targetId)}`, label)
    }
    for (const environment of runtimeEnvironments) {
      labels.set(`runtime:${encodeURIComponent(environment.id)}`, environment.name)
    }
    for (const [hostId, label] of hostLabelOverrides) {
      labels.set(hostId, label)
    }
    return labels
  }, [hostLabelOverrides, runtimeEnvironments, sshTargetLabels, t])
  useEffect(() => {
    if ((!selected || list.selectedExternal) && activePaneTab === 'runs') {
      setActivePaneTab('overview')
    }
  }, [activePaneTab, list.selectedExternal, selected, setActivePaneTab])

  return {
    selectedRepo,
    selectedWorktree,
    selectedRunNowAvailability,
    targetAbsenceContext,
    selectedTargetAbsenceStatus,
    canSaveDraft,
    getAutomationRepoHostLabel,
    hostLabelById,
    dialogRepos: destinationForm.dialogRepos,
    dialogWorktrees: destinationForm.dialogWorktrees
  }
}

export type AutomationsPagePresentationState = ReturnType<
  typeof useAutomationsPagePresentationState
>
