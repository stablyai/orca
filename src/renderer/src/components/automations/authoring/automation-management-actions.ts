import {
  deleteAutomationForTarget,
  updateAutomationForTarget
} from '../hosts/automation-host-client'
import type { AutomationUpdateInput } from '../../../../../shared/automations/automation-definition'
import {
  dispatchAutomationDelete,
  dispatchAutomationUpdate
} from '../hosts/automation-row-action-dispatch'
import { persistConfirmationSkipPreference } from '@/components/dismiss/confirmation/confirmation-skip-preference'
import type { AutomationListRow } from '../listing/automation-list-row-identity'
import type { AutomationsPageActionContext } from '../automations-page-action-context'
import type { SetupTrustMismatch } from '../../../../../shared/worktree/create-types'
import { reviewAutomationSkippedSetup } from './automation-setup-review'
import { createAutomationBulkActions } from './automation-bulk-actions'

/** Fenced toggle/delete handlers and the confirmation preference flow. */
export function createAutomationManagementActions(context: AutomationsPageActionContext) {
  const { store, local, destination, pageRefresh } = context
  const { settings } = store
  const {
    selectAutomationId,
    selectedRowKey,
    setSelectedAutomationRunPageId,
    setActivePaneTab,
    setIsDetailOpen,
    setDontAskDeleteAgain,
    setDeleteTarget,
    deleteTarget,
    dontAskDeleteAgain
  } = local
  const {
    automationHostTargetFor,
    automationDispatchContext,
    reportOwnerAction,
    invalidateRowHost
  } = destination

  const toggleAutomation = async (row: AutomationListRow): Promise<void> => {
    const result = await dispatchAutomationUpdate(
      automationDispatchContext,
      { rowKey: row.key, automationId: row.automation.id },
      { enabled: !row.automation.enabled },
      () =>
        updateAutomationForTarget(
          row.automation,
          { enabled: !row.automation.enabled },
          automationHostTargetFor(row)
        )
    )
    reportOwnerAction(row.key, result.ok ? null : result.notice)
    if (result.ok) {
      invalidateRowHost(row.key, 'definition')
    }
    await pageRefresh.refresh()
  }

  const updateAutomationRow = async (
    row: AutomationListRow,
    updates: AutomationUpdateInput
  ): Promise<boolean> => {
    const result = await dispatchAutomationUpdate(
      automationDispatchContext,
      { rowKey: row.key, automationId: row.automation.id },
      updates,
      () => updateAutomationForTarget(row.automation, updates, automationHostTargetFor(row)),
      'save'
    )
    reportOwnerAction(row.key, result.ok ? null : result.notice)
    if (result.ok) {
      invalidateRowHost(row.key, 'definition')
    }
    await pageRefresh.refresh()
    return result.ok
  }

  const reviewSkippedSetup = (row: AutomationListRow, content: SetupTrustMismatch): void => {
    void reviewAutomationSkippedSetup(row.automation, content, (setupTrustHash) =>
      updateAutomationRow(row, {
        setupDecision: 'run',
        ...(setupTrustHash ? { setupTrustHash } : {})
      })
    ).catch((error: unknown) => {
      console.error('Failed to approve the automation setup:', error)
    })
  }

  const deleteAutomation = async (row: AutomationListRow): Promise<void> => {
    const result = await dispatchAutomationDelete(
      automationDispatchContext,
      { rowKey: row.key, automationId: row.automation.id },
      () => deleteAutomationForTarget(row.automation, automationHostTargetFor(row))
    )
    reportOwnerAction(row.key, result.ok ? null : result.notice)
    if (result.ok) {
      if (selectedRowKey === row.key) {
        selectAutomationId(null)
        setIsDetailOpen(false)
        setSelectedAutomationRunPageId(null)
        setActivePaneTab('overview')
      }
      invalidateRowHost(row.key, 'definition')
    }
    await pageRefresh.refresh()
  }

  const persistDeleteAutomationPreference = (): void => {
    persistConfirmationSkipPreference('skipDeleteAutomationConfirm')
  }

  const requestDeleteAutomation = (row: AutomationListRow): void => {
    if (settings?.skipDeleteAutomationConfirm) {
      void deleteAutomation(row)
      return
    }
    setDontAskDeleteAgain(false)
    setDeleteTarget(row)
  }
  const confirmDeleteAutomation = async (): Promise<void> => {
    if (!deleteTarget) {
      return
    }
    if (dontAskDeleteAgain) {
      persistDeleteAutomationPreference()
    }
    const target = deleteTarget
    setDeleteTarget(null)
    setDontAskDeleteAgain(false)
    await deleteAutomation(target)
  }

  const bulkActions = createAutomationBulkActions(context, requestDeleteAutomation)

  return {
    toggleAutomation,
    reviewSkippedSetup,
    deleteAutomation,
    requestDeleteAutomation,
    confirmDeleteAutomation,
    ...bulkActions
  }
}
