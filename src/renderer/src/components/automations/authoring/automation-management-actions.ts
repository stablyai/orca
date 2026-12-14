import { activeAutomationPauseUntil } from '../../../../../shared/automations/scheduling/automation-timed-pause'
import {
  deleteAutomationForTarget,
  updateAutomationForTarget
} from '../hosts/automation-host-client'
import type { AutomationUpdateInput } from '../../../../../shared/automations/automation-definition'
import {
  dispatchAutomationDelete,
  dispatchAutomationUpdate
} from '../hosts/automation-row-action-dispatch'
import { persistSkipDeleteAutomationConfirm } from './automation-delete-confirm-preference'
import type { AutomationListRow } from '../listing/automation-list-row-identity'
import type { AutomationsPageActionContext } from '../automations-page-action-context'
import type { SetupTrustMismatch } from '../../../../../shared/worktree/create-types'
import { reviewAutomationSkippedSetup } from './automation-setup-review'

/** Fenced toggle/delete handlers and the confirmation preference flow. */
export function createAutomationManagementActions({
  store,
  local,
  list,
  destination,
  pageRefresh
}: AutomationsPageActionContext) {
  const { updateSettings, openSettingsPage, openSettingsTarget, settings } = store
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

  const updateAutomationRow = async (
    row: AutomationListRow,
    updates: AutomationUpdateInput,
    action: 'save' | 'toggle' = 'save'
  ): Promise<string | null> => {
    const result = await dispatchAutomationUpdate(
      automationDispatchContext,
      { rowKey: row.key, automationId: row.automation.id },
      updates,
      () => updateAutomationForTarget(row.automation, updates, automationHostTargetFor(row)),
      action
    )
    reportOwnerAction(row.key, result.ok ? null : result.notice)
    if (result.ok) {
      invalidateRowHost(row.key, 'definition')
    }
    await pageRefresh.refresh()
    return result.ok ? null : result.notice.message
  }

  const toggleAutomation = async (row: AutomationListRow): Promise<void> => {
    const updates = activeAutomationPauseUntil(row.automation, Date.now())
      ? { pauseUntil: null }
      : { enabled: !row.automation.enabled }
    await updateAutomationRow(row, updates, 'toggle')
  }

  const reviewSkippedSetup = (row: AutomationListRow, content: SetupTrustMismatch): void => {
    void reviewAutomationSkippedSetup(
      row.automation,
      content,
      async (setupTrustHash) =>
        (await updateAutomationRow(row, {
          setupDecision: 'run',
          ...(setupTrustHash ? { setupTrustHash } : {})
        })) === null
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
    persistSkipDeleteAutomationConfirm({ updateSettings, openSettingsPage, openSettingsTarget })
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

  const selectedRow = list.selectedRow
  return {
    toggleAutomation,
    pauseAutomationUntil: selectedRow
      ? (pauseUntil: number) => updateAutomationRow(selectedRow, { pauseUntil })
      : undefined,
    reviewSkippedSetup,
    deleteAutomation,
    requestDeleteAutomation,
    confirmDeleteAutomation
  }
}

export type AutomationManagementActions = ReturnType<typeof createAutomationManagementActions>
