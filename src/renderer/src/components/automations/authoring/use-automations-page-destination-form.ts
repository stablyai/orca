import { resolveAutomationEditDestination } from './automation-orca-save-operations'
import { AUTOMATION_ORPHAN_ISSUES } from '../../../../../shared/automations/ownership/automation-list-scope'
import { findAutomationRepo } from '../../../../../shared/automations/ownership/automation-repo-target'
import {
  recordedAutomationRunContext,
  isSameAutomationWorkspace
} from './automation-recorded-target'
import { useCallback, useEffect, useMemo, useRef } from 'react'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { useTranslate } from '@/i18n/use-translate'
import { isSameRepoRow } from '@/store/repos/repo-host-identity'
import { automationWorktreesForRepo } from '../listing/automation-list-row-identity'
import { getAutomationCreateRepos } from './automation-create-projects'
import {
  automationCreateEligibleProjects,
  automationCreateHostFor,
  automationCreateHostStableKey,
  automationCreateProjectMismatch,
  resolveAutomationCreateDestination,
  type AutomationCreateDestination
} from './automation-create-destination'
import {
  getAutomationAuthorityTarget,
  getAutomationListTarget,
  getAutomationOwnerTarget,
  getAutomationTargetFromHostId,
  type AutomationHostTarget
} from '../hosts/automation-host-client'
import { automationAuthorityCatalogKey } from '../hosts/automation-host-catalog-types'
import {
  capturedAutomationOwner,
  type AutomationCapturedOwner
} from '../hosts/automation-captured-owner'
import { buildAutomationRunContextForRepo } from './automation-run-context'
import type { AutomationCreateDestinationControl } from './use-automation-create-destination'
import type { AutomationsPageDestinationState } from './use-automations-page-destination-state'
import type { AutomationsPageListState } from '../listing/use-automations-page-list-state'
import type { AutomationsPageLocalState } from '../use-automations-page-local-state'
import type { AutomationsPageStoreState } from '../use-automations-page-store-state'

/** Editor project/workspace projections for the captured create or edit host. */
export function useAutomationsPageDestinationForm({
  store,
  local,
  list,
  base
}: {
  store: AutomationsPageStoreState
  local: AutomationsPageLocalState
  list: AutomationsPageListState
  base: AutomationsPageDestinationState
}) {
  const t = useTranslate()
  const {
    repos,
    projectHostSetups,
    worktreesByRepo,
    fetchRuntimeEnvironmentRepos,
    fetchWorktrees,
    settings
  } = store
  const {
    createOpen,
    editingAutomationId,
    editingRowKey,
    editingHostStableKey,
    setEditingHostStableKey,
    setEditingDestination,
    setTargetEdited,
    setDraft,
    draft,
    draftRef
  } = local
  const { visibleRows, hostCatalog, capturedAutomationOwners } = list
  const { automationHostTarget, automationHostTargetForRowKey, repoTables, editorProjects } = base
  const editingRow = editingRowKey
    ? (visibleRows.find((row) => row.key === editingRowKey) ?? null)
    : null
  const captured = capturedAutomationOwner(capturedAutomationOwners, editingRowKey)
  const editingRowCapturedOwner: AutomationCapturedOwner['owner'] = capturedAutomationOwner(
    capturedAutomationOwners,
    editingRowKey
  ).owner
  const automationDialogTarget: AutomationHostTarget = (() => {
    if (editingAutomationId === null) {
      return getAutomationListTarget(settings)
    }
    if (captured.authority) {
      return getAutomationAuthorityTarget(captured.authority)
    }
    if (editingRow && !editingRowCapturedOwner) {
      return getAutomationOwnerTarget(editingRow.automation, automationHostTarget)
    }
    return (
      automationHostTargetForRowKey(editingRowKey) ??
      getAutomationTargetFromHostId(editingRow?.automation.runContext?.hostId)
    )
  })()
  const dialogAuthorityRepos = getAutomationCreateRepos(repos, automationDialogTarget)
  const dialogAuthorityKey = automationAuthorityCatalogKey(
    automationDialogTarget.kind === 'environment'
      ? { kind: 'runtime', environmentId: automationDialogTarget.environmentId }
      : { kind: 'desktop' }
  )
  const editHostEntries = hostCatalog.entries
  const editHostResolution = resolveAutomationCreateDestination(
    editingHostStableKey
      ? editHostEntries.find((entry) => entry.stableKey === editingHostStableKey)
      : null
  )
  const recordedAutomation =
    captured.selector?.kind === 'orphan' &&
    captured.selector.issue === AUTOMATION_ORPHAN_ISSUES.hostReselection &&
    editingRow?.automation.runContext
      ? editingRow.automation
      : null
  const recordedTargetSelected = !!(
    recordedAutomation &&
    isSameAutomationWorkspace(recordedAutomation, draft) &&
    editHostResolution.status === 'ready' &&
    recordedAutomationRunContext(recordedAutomation, captured, editHostResolution)
  )
  const editHostProjects =
    editHostResolution.status === 'ready'
      ? automationCreateEligibleProjects(repoTables, editHostResolution, repos)
      : dialogAuthorityRepos
  const editMoveTargetEntry =
    editHostResolution.status === 'ready' &&
    automationAuthorityCatalogKey(editHostResolution.authority) !== dialogAuthorityKey
      ? editHostResolution.entry
      : null
  // A host's project table can load after the editor opened on it; the chosen project then holds.
  const editingDestination =
    local.editingDestination ??
    (editHostResolution.status === 'ready' &&
    draft.projectId &&
    !automationCreateProjectMismatch(repoTables, editHostResolution, draft.projectId)
      ? { projectId: draft.projectId, destination: editHostResolution }
      : null)
  const editSaveDestination = resolveAutomationEditDestination(
    {
      currentAutomation: editingRow?.automation ?? null,
      editingAutomationId,
      editingDestination,
      draft,
      targetEdited: local.targetEdited,
      rowKey: editingRowKey,
      automationDialogTarget,
      editHostEntries,
      rowRecoveryHost: base.rowRecoveryHost
    },
    t
  )
  const editorSaveAuthority =
    editingAutomationId === null
      ? base.createDestination.control.resolution.status === 'ready'
        ? base.createDestination.control.resolution.authority
        : undefined
      : local.targetEdited
        ? editSaveDestination.ok && editHostResolution.status === 'ready'
          ? editHostResolution.authority
          : undefined
        : (captured.authority ?? base.automationDispatchContext.authority)
  const editDestinationRuntimeEnvironmentId =
    editHostResolution.status === 'ready' && editHostResolution.authority.kind === 'runtime'
      ? editHostResolution.authority.environmentId
      : null
  useEffect(() => {
    if (editDestinationRuntimeEnvironmentId) {
      void fetchRuntimeEnvironmentRepos(editDestinationRuntimeEnvironmentId)
    }
  }, [editDestinationRuntimeEnvironmentId, fetchRuntimeEnvironmentRepos])

  const handleEditHostChange = (stableKey: string): void => {
    setTargetEdited(true)
    setEditingHostStableKey(stableKey)
    const resolved = resolveAutomationCreateDestination(
      editHostEntries.find((entry) => entry.stableKey === stableKey)
    )
    const projectId = draftRef.current.projectId
    if (
      recordedAutomation &&
      isSameAutomationWorkspace(recordedAutomation, draftRef.current) &&
      resolved.status === 'ready' &&
      recordedAutomationRunContext(recordedAutomation, captured, resolved)
    ) {
      setEditingDestination({ projectId, destination: resolved })
      return
    }
    if (
      projectId &&
      resolved.status === 'ready' &&
      !automationCreateProjectMismatch(repoTables, resolved, projectId)
    ) {
      setEditingDestination({ projectId, destination: resolved })
      if (editingHostStableKey !== null && editingHostStableKey !== stableKey) {
        setDraft((current) => ({ ...current, workspaceId: '', baseBranch: '' }))
        if (resolved.authority.kind === 'runtime') {
          void fetchWorktrees(projectId, {
            executionHostId: toRuntimeExecutionHostId(resolved.authority.environmentId)
          })
        }
      }
      return
    }
    setEditingDestination(null)
    setDraft((current) => ({ ...current, projectId: '', workspaceId: '', baseBranch: '' }))
  }
  const editDestinationControl: AutomationCreateDestinationControl = {
    entries: editHostEntries,
    resolution: editHostResolution,
    onSelect: handleEditHostChange,
    projects: editHostProjects,
    recordedProject:
      recordedAutomation && (!editingHostStableKey || recordedTargetSelected)
        ? { id: recordedAutomation.projectId, label: recordedAutomation.runContext!.path }
        : undefined,
    moveWarning: editMoveTargetEntry
      ? t(
          'auto.components.automations.createDestination.move',
          'Saving creates this automation on {host} and deletes the original and its run history.'
        ).replace('{host}', () => editMoveTargetEntry.authorityLabel)
      : null
  }
  const dialogRepos = editingAutomationId !== null ? editHostProjects : editorProjects

  const dialogProject = findAutomationRepo(dialogRepos, draft.projectId)
  const project = dialogProject ?? dialogRepos.find((repo) => repo.id === draft.projectId)
  const previousProject = useRef(project)
  useEffect(() => {
    const previous = previousProject.current
    previousProject.current = project
    if (!createOpen || editingAutomationId !== null || !draft.projectId) {
      return
    }
    // A repo id on a different host has its own branches and workspaces.
    const changedOwner =
      previous && project && previous.id === project.id && !isSameRepoRow(previous, project)
    if (!project || changedOwner) {
      const projectId = project?.id ?? ''
      setDraft((current) => ({ ...current, projectId, workspaceId: '', baseBranch: '' }))
    }
  }, [createOpen, editingAutomationId, draft.projectId, project, setDraft])

  const dialogWorktrees = useMemo(() => {
    const candidates = worktreesByRepo[draft.projectId] ?? []
    return project ? automationWorktreesForRepo(candidates, project, repos) : []
  }, [project, draft.projectId, repos, worktreesByRepo])
  const destinationForProject = useCallback(
    (projectId: string, hostStableKey?: string | null): AutomationCreateDestination | null => {
      const selectedEntry = hostStableKey
        ? hostCatalog.entries.find((candidate) => candidate.stableKey === hostStableKey)
        : null
      if (hostStableKey) {
        const selected = resolveAutomationCreateDestination(selectedEntry)
        return selected.status === 'ready' &&
          (!automationCreateProjectMismatch(repoTables, selected, projectId) ||
            (recordedAutomation?.projectId === projectId &&
              !!recordedAutomationRunContext(recordedAutomation, captured, selected)))
          ? selected
          : null
      }
      const runContext = buildAutomationRunContextForRepo({
        repoId: projectId,
        repos,
        projectHostSetups
      })
      if (!runContext) {
        return null
      }
      const entry = automationCreateHostFor(
        hostCatalog.entries,
        automationCreateHostStableKey(runContext.hostId)
      )
      const resolved = resolveAutomationCreateDestination(entry)
      return resolved.status === 'ready' ? resolved : null
    },
    [hostCatalog.entries, projectHostSetups, repoTables, repos, recordedAutomation, captured]
  )

  return {
    editingRow,
    editingDestination,
    editorSaveAuthority,
    recordedTargetSelected,
    editingRowCapturedOwner,
    automationDialogTarget,
    dialogAuthorityRepos,
    dialogAuthorityKey,
    editHostEntries,
    editHostResolution,
    editHostProjects,
    editMoveTargetEntry,
    editDestinationRuntimeEnvironmentId,
    handleEditHostChange,
    editDestinationControl,
    dialogRepos,
    dialogProject,
    dialogWorktrees,
    destinationForProject,
    projectHostSetups,
    settings
  }
}

export type AutomationsPageDestinationFormState = ReturnType<
  typeof useAutomationsPageDestinationForm
>
