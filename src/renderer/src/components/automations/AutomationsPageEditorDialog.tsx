import React, { useMemo } from 'react'
import { useBots, useBotsEnabled } from '@/lib/bot-catalog'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { AutomationEditorDialog } from './authoring/AutomationEditorDialog'
import { changedSavedPrompt } from './authoring/automation-draft-model'
import { getAutomationAuthorityTarget } from './hosts/automation-host-client'
import { automationEditorBots } from './listing/automation-list-bot-host'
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
  const { projectHostSetups, repoMap, settings } = store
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
    setEditorNoticeHost
  } = local
  const bots = useBots()
  const botsEnabled = useBotsEnabled()
  const editingBotId = draft.bot?.botId
  const { hostCatalog } = list
  const { desktopAliasEnvironmentId } = hostCatalog
  const savedPrompt = changedSavedPrompt(
    draft,
    local.draftAtOpen,
    list.visibleRows.find((row) => row.key === local.editingRowKey)?.automation
  )
  const ownerHostId =
    editingAutomationId !== null && draft.bot
      ? getRuntimeTargetHostId(destinationForm.automationDialogTarget)
      : undefined
  const editorBots = useMemo(
    () =>
      automationEditorBots(bots, {
        botsEnabled,
        editingBotId,
        ownerHostId,
        desktopAliasEnvironmentId
      }),
    [bots, botsEnabled, editingBotId, ownerHostId, desktopAliasEnvironmentId]
  )
  return (
    <AutomationEditorDialog
      open={createOpen}
      isEditing={editingAutomationId !== null}
      targetEdited={local.targetEdited}
      recordedTargetSelected={destinationForm.recordedTargetSelected}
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
          void pageRefresh.refresh({ refreshExternalScopeKeys: [] })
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
        }
      }}
      onDraftChange={editorActions.handleDraftChange}
      onUseSavedPrompt={
        savedPrompt === null
          ? undefined
          : () => {
              // The form starts from that text now, so a save sends only what is typed after this.
              local.setDraftAtOpen((opened) => opened && { ...opened, prompt: savedPrompt })
              editorActions.handleDraftChange((current) => ({ ...current, prompt: savedPrompt }))
            }
      }
      onSetupDecisionTouched={setup.markSetupDecisionTouched}
      onApplyTemplate={draftEffects.applyTemplateToDraft}
      onSave={() => void saveAutomation()}
    />
  )
}
