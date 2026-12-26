import React from 'react'
import {
  AutomationDeleteDialog,
  BulkAutomationDeleteDialog,
  ExternalAutomationDeleteDialog
} from './authoring/AutomationDeleteDialogs'
import type { AutomationsPageController } from './use-automations-page-controller'

export function AutomationsPageDeleteDialogs({
  controller
}: {
  controller: AutomationsPageController
}): React.JSX.Element {
  const { local, managementActions, externalActions } = controller
  const {
    deleteTarget,
    dontAskDeleteAgain,
    deleteConfirmButtonRef,
    setDeleteTarget,
    setDontAskDeleteAgain,
    bulkDeleteTargets,
    bulkDeleteConfirmButtonRef,
    setBulkDeleteTargets,
    externalDeleteTarget,
    externalDeleteConfirmButtonRef,
    setExternalDeleteTarget
  } = local
  return (
    <>
      <AutomationDeleteDialog
        deleteTarget={deleteTarget?.automation ?? null}
        dontAskDeleteAgain={dontAskDeleteAgain}
        confirmButtonRef={deleteConfirmButtonRef}
        onOpenChange={(open) => {
          if (!open) {
            setDeleteTarget(null)
            setDontAskDeleteAgain(false)
          }
        }}
        onDontAskAgainToggle={() => setDontAskDeleteAgain(!dontAskDeleteAgain)}
        onCancel={() => {
          setDeleteTarget(null)
          setDontAskDeleteAgain(false)
        }}
        onConfirm={() => void managementActions.confirmDeleteAutomation()}
      />
      <BulkAutomationDeleteDialog
        automations={
          bulkDeleteTargets?.map((row) => ({ key: row.key, name: row.automation.name })) ?? null
        }
        confirmButtonRef={bulkDeleteConfirmButtonRef}
        onOpenChange={(open) => {
          if (!open) {
            setBulkDeleteTargets(null)
          }
        }}
        onCancel={() => setBulkDeleteTargets(null)}
        onConfirm={() => void managementActions.confirmBulkDeleteAutomations()}
      />
      <ExternalAutomationDeleteDialog
        externalDeleteTarget={externalDeleteTarget}
        confirmButtonRef={externalDeleteConfirmButtonRef}
        onOpenChange={(open) => {
          if (!open) {
            setExternalDeleteTarget(null)
          }
        }}
        onCancel={() => setExternalDeleteTarget(null)}
        onConfirm={() => void externalActions.confirmDeleteExternalAutomation()}
      />
    </>
  )
}
