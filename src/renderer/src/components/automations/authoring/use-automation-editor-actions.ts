import { useCallback, useEffect } from 'react'
import { findAutomationRepo } from '../../../../../shared/automations/ownership/automation-repo-target'
import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { buildAutomationEditDraft } from './automation-edit-draft'
import { AUTOMATION_DEFAULT_TIME } from './automation-draft-model'
import type { AutomationTemplate } from './automation-templates'
import { dispatchAutomationReread } from '../hosts/automation-row-action-dispatch'
import { listAutomationsForTarget } from '../hosts/automation-host-client'
import { automationCreateHostFor } from './automation-create-destination'
import type { AutomationDraft } from './AutomationEditorDialog'
import { preloadAutomationsEditorDialog } from '../LazyAutomationsPageEditorDialog'
import type { AutomationListRow } from '../listing/automation-list-row-identity'
import type { AutomationsPageDestinationState } from './use-automations-page-destination-state'
import type { AutomationsPageDestinationFormState } from './use-automations-page-destination-form'
import type { AutomationsPageLocalState } from '../use-automations-page-local-state'
import type { AutomationsPageStoreState } from '../use-automations-page-store-state'

/** Dialog open/edit actions, including host-captured re-reads and project changes. */
export function useAutomationEditorActions({
  store,
  local,
  destination,
  destinationForm
}: {
  store: AutomationsPageStoreState
  local: AutomationsPageLocalState
  destination: AutomationsPageDestinationState
  destinationForm: AutomationsPageDestinationFormState
}) {
  const { defaultAgent, fetchWorktrees } = store
  const {
    editRequestRef,
    setEditingAutomationId,
    setEditingRowKey,
    setEditingDestination,
    setEditingHostStableKey,
    setDraft,
    setDraftAtOpen,
    setTargetEdited,
    setCreateOpen,
    draftRef,
    editingAutomationId,
    editingHostStableKey
  } = local
  const { automationDispatchContext, rowRecoveryHost } = destination
  const {
    destinationForProject,
    dialogRepos,
    dialogProject,
    dialogWorktrees,
    editDestinationControl,
    editHostEntries
  } = destinationForm

  // Automatic selections and late project catalogs do not pass through handleProjectChange.
  const missingWorktrees =
    local.createOpen &&
    editingAutomationId === null &&
    !local.draft.bot &&
    local.draft.workspaceMode === 'existing' &&
    dialogWorktrees.length === 0
  const projectIdToLoad = missingWorktrees ? dialogProject?.id : undefined
  const hostIdToLoad =
    missingWorktrees && dialogProject ? getRepoExecutionHostId(dialogProject) : undefined
  useEffect(() => {
    if (projectIdToLoad && hostIdToLoad) {
      void fetchWorktrees(projectIdToLoad, { executionHostId: hostIdToLoad })
    }
  }, [fetchWorktrees, hostIdToLoad, projectIdToLoad])

  const openCreateDialog = (template?: AutomationTemplate): void => {
    preloadAutomationsEditorDialog()
    editRequestRef.current += 1
    setEditingAutomationId(null)
    setEditingDestination(null)
    setEditingHostStableKey(null)
    const baseDraft: AutomationDraft = {
      name: '',
      prompt: '',
      agentId: defaultAgent,
      extraAgentArgs: '',
      bot: null,
      // The draft effect picks defaults once opening the dialog has resolved its host.
      projectId: '',
      workspaceMode: 'existing',
      workspaceId: '',
      baseBranch: '',
      setupDecision: undefined,
      reuseSession: false,
      precheckCommand: '',
      precheckTimeoutSeconds: '60',
      preset: 'weekdays',
      time: AUTOMATION_DEFAULT_TIME,
      dayOfWeek: '1',
      customSchedule: '',
      missedRunGraceMinutes: '720',
      savedSchedule: null,
      scheduleWarning: null
    }
    const nextDraft = template
      ? {
          ...baseDraft,
          name: template.name,
          prompt: template.prompt,
          preset: template.preset,
          time: template.time ?? baseDraft.time,
          dayOfWeek: template.dayOfWeek ?? baseDraft.dayOfWeek,
          agentId: template.agentId ?? baseDraft.agentId,
          missedRunGraceMinutes: template.missedRunGraceMinutes ?? baseDraft.missedRunGraceMinutes
        }
      : baseDraft
    setDraft(nextDraft)
    setDraftAtOpen(nextDraft)
    setTargetEdited(false)
    setCreateOpen(true)
  }

  /** Resolves true once the edit session is set; headless keeps the dialog closed for Migrate. */
  const openEditDialog = async (
    row: AutomationListRow,
    { headless = false }: { headless?: boolean } = {}
  ): Promise<boolean> => {
    if (!headless) {
      preloadAutomationsEditorDialog()
    }
    const requestId = (editRequestRef.current += 1)
    const automationId = row.automation.id
    const reread = await dispatchAutomationReread(
      automationDispatchContext,
      { rowKey: row.key, automationId },
      async () =>
        (await listAutomationsForTarget({ kind: 'local' })).find(
          (entry) => entry.id === automationId
        ) ?? null
    )
    if (!reread.ok && reread.notice.severity === 'owner') {
      destination.reportOwnerAction(row.key, reread.notice)
      return false
    }
    const latest = (reread.ok ? reread.value : null) ?? row.automation
    if (requestId !== editRequestRef.current) {
      return false
    }
    setEditingAutomationId(latest.id)
    setEditingRowKey(row.key)
    const rowHostStableKey = rowRecoveryHost(row.key)?.stableKey ?? null
    const initialHost = automationCreateHostFor(editHostEntries, rowHostStableKey)
    // A managed SSH host's row can only be saved by moving it to that host's Orca server.
    const movingToServer = initialHost !== null && initialHost.stableKey !== rowHostStableKey
    const initialDestination = destinationForProject(
      latest.projectId,
      initialHost?.stableKey ?? null
    )
    setEditingDestination(
      initialDestination ? { projectId: latest.projectId, destination: initialDestination } : null
    )
    setEditingHostStableKey(
      initialDestination?.entry.stableKey ?? (movingToServer ? initialHost.stableKey : null)
    )
    const nextDraft = buildAutomationEditDraft(latest)
    setDraft(nextDraft)
    setDraftAtOpen(nextDraft)
    setTargetEdited(movingToServer)
    setCreateOpen(!headless)
    return true
  }

  const handleProjectChange = useCallback(
    (projectId: string): void => {
      setTargetEdited(true)
      if (
        editDestinationControl.recordedProject?.id === projectId &&
        draftRef.current.projectId === projectId
      ) {
        return
      }
      if (editingAutomationId !== null) {
        const target = destinationForProject(projectId, editingHostStableKey)
        setEditingDestination(target ? { projectId, destination: target } : null)
        if (target) {
          setEditingHostStableKey(target.entry.stableKey)
        }
        const project = findAutomationRepo(dialogRepos, projectId)
        if (project) {
          void fetchWorktrees(projectId, { executionHostId: getRepoExecutionHostId(project) })
        }
      }
      // Let the draft effect choose from the current host's worktrees, including late listings.
      setDraft((current) => ({ ...current, projectId, workspaceId: '', baseBranch: '' }))
    },
    [
      destinationForProject,
      editDestinationControl.recordedProject,
      draftRef,
      editingAutomationId,
      editingHostStableKey,
      dialogRepos,
      fetchWorktrees,
      setEditingHostStableKey,
      setEditingDestination,
      setDraft,
      setTargetEdited
    ]
  )
  const handleDraftChange = useCallback(
    (updater: (current: AutomationDraft) => AutomationDraft): void => {
      const current = draftRef.current
      const next = updater(current)
      draftRef.current = next
      setDraft(next)
      if (
        editingAutomationId !== null &&
        (next.projectId !== current.projectId ||
          next.workspaceId !== current.workspaceId ||
          next.workspaceMode !== current.workspaceMode)
      ) {
        setTargetEdited(true)
        const target = destinationForProject(next.projectId, editingHostStableKey)
        setEditingDestination(target ? { projectId: next.projectId, destination: target } : null)
        if (target) {
          setEditingHostStableKey(target.entry.stableKey)
        }
      }
    },
    [
      destinationForProject,
      draftRef,
      editingAutomationId,
      editingHostStableKey,
      setDraft,
      setTargetEdited,
      setEditingDestination,
      setEditingHostStableKey
    ]
  )

  return {
    openCreateDialog,
    openEditDialog,
    handleProjectChange,
    handleDraftChange
  }
}

export type AutomationEditorActions = ReturnType<typeof useAutomationEditorActions>
