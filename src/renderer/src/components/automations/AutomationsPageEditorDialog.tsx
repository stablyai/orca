import React, { useMemo } from 'react'
import { useBots, useBotsEnabled } from '@/lib/bot-catalog'
import { AutomationEditorDialog } from './authoring/AutomationEditorDialog'
import {
  automationWorkspaceRefreshKey,
  resolveAutomationEditWorktreeHostId,
  resolveAutomationWorkspaceStatus
} from './authoring/automation-workspace-availability'
import { getAutomationAuthorityTarget } from './hosts/automation-host-client'
import type { AutomationsPageController } from './use-automations-page-controller'

/** Create/edit dialog wiring; the dialog itself owns its layout and validation. */
export function AutomationsPageEditorDialog({
  controller
}: {
  controller: AutomationsPageController
}): React.JSX.Element {
  const {
    store,
    local,
    list,
    destination,
    destinationForm,
    setup,
    presentation,
    pageRefresh,
    draftEffects,
    editorActions,
    saveAutomation
  } = controller
  const {
    repos,
    projectGroups,
    projectHostSetups,
    repoMap,
    settings,
    worktreesByRepo,
    detectedWorktreesByRepo,
    worktreeCatalogAuthorityByRepoHost,
    sshConnectionStates,
    runtimeEnvironments,
    removedRuntimeEnvironmentIds,
    repoCatalogByHost,
    folderWorkspaceCatalogByHost,
    folderWorkspaces
  } = store
  const {
    createOpen,
    editingAutomationId,
    isSaving,
    automationYamlHooksByRepoKey,
    draft,
    setCreateOpen,
    editorNotice,
    setEditorNotice,
    editorNoticeHost,
    setEditorNoticeHost,
    workspaceRefreshState,
    setWorkspaceRefreshState,
    workspaceRefreshRequestRef
  } = local
  const bots = useBots()
  const botsEnabled = useBotsEnabled()
  const editingBotId = draft.bot?.botId
  const editorBots = useMemo(
    () => (botsEnabled ? bots : bots.filter((bot) => bot.id === editingBotId)),
    [botsEnabled, bots, editingBotId]
  )
  const { hostCatalog } = list
  const editTargetHostId =
    editingAutomationId !== null && destinationForm.editingRow
      ? resolveAutomationEditWorktreeHostId({
          automation: destinationForm.editingRow.automation,
          destination:
            destinationForm.editHostResolution.status === 'ready'
              ? destinationForm.editHostResolution
              : null,
          authority: destinationForm.editingRow.catalogRef?.authority
        })
      : null
  const refreshKey =
    draft.projectId && editTargetHostId
      ? automationWorkspaceRefreshKey(draft.projectId, editTargetHostId)
      : null
  const workspaceStatus = resolveAutomationWorkspaceStatus({
    isEditing: editingAutomationId !== null,
    isBot: draft.bot !== null,
    workspaceMode: draft.workspaceMode,
    workspaceId: draft.workspaceId,
    projectId: draft.projectId,
    targetHostId: editTargetHostId,
    projectInHostCatalog: destinationForm.dialogRepos.some((repo) => repo.id === draft.projectId),
    worktrees: destinationForm.dialogWorktrees,
    folderWorkspaces,
    refreshStatus:
      refreshKey && workspaceRefreshState?.key === refreshKey
        ? workspaceRefreshState.status
        : 'idle',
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
    }
  })
  return (
    <AutomationEditorDialog
      open={createOpen}
      isEditing={editingAutomationId !== null}
      isSaving={isSaving}
      canSave={presentation.canSaveDraft}
      createDestination={destination.createDestination.control}
      editDestination={destinationForm.editDestinationControl}
      launchAuthority={destinationForm.editorSaveAuthority}
      notice={editorNotice}
      onNoticeRecover={(action) => {
        const host = editorNoticeHost ?? destination.editorRecoveryHost
        setEditorNotice(null)
        setEditorNoticeHost(null)
        hostCatalog.recover(action, host)
        if (action === 'retry') {
          void pageRefresh.refresh()
        }
      }}
      onNoticeDismiss={() => {
        setEditorNotice(null)
        setEditorNoticeHost(null)
      }}
      repos={destinationForm.dialogRepos}
      projectHostSetups={projectHostSetups}
      automationYamlHooksByRepoKey={automationYamlHooksByRepoKey}
      getAutomationHooksCacheKey={setup.getAutomationHooksCacheKey}
      repoMap={repoMap}
      worktrees={destinationForm.dialogWorktrees}
      workspaceStatus={workspaceStatus}
      settings={settings}
      draft={draft}
      bots={editorBots}
      onProjectChange={editorActions.handleProjectChange}
      getRepoHostLabel={presentation.getAutomationRepoHostLabel}
      allowAddProject={
        editingAutomationId !== null
          ? destinationForm.editHostResolution.status === 'ready'
            ? getAutomationAuthorityTarget(destinationForm.editHostResolution.authority).kind ===
              'local'
            : destinationForm.automationDialogTarget.kind === 'local'
          : destinationForm.automationDialogTarget.kind === 'local'
      }
      onOpenChange={(open) => {
        setCreateOpen(open)
        if (!open) {
          setEditorNotice(null)
          setEditorNoticeHost(null)
          workspaceRefreshRequestRef.current += 1
          setWorkspaceRefreshState(null)
        }
      }}
      onDraftChange={editorActions.handleDraftChange}
      onSetupDecisionTouched={setup.markSetupDecisionTouched}
      onApplyTemplate={draftEffects.applyTemplateToDraft}
      onSave={() => void saveAutomation()}
    />
  )
}
