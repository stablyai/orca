import {
  deleteAutomationForTarget,
  updateAutomationForTarget
} from '../hosts/automation-host-client'
import type { AutomationUpdateInput } from '#shared/automations/automation-definition'
import { automationSwitched } from '#shared/automations/automation-end'
import {
  dispatchAutomationDelete,
  dispatchAutomationUpdate,
  type AutomationActionNotice,
  type AutomationDispatchResult
} from '../hosts/automation-row-action-dispatch'
import { persistConfirmationSkipPreference } from '@/lib/confirmation/confirmation-skip-preference'
import type { AutomationListRow } from '../listing/automation-list-row-identity'
import type { AutomationsPageActionContext } from '../automations-page-action-context'
import type { SetupTrustMismatch } from '#shared/worktree/create-types'
import { reviewAutomationSkippedSetup } from './automation-setup-review'
import { translate } from '@/i18n/i18n'

const NAMES_SHOWN = 5

/** Fenced toggle/delete handlers and the confirmation preference flow. */
export function createAutomationManagementActions({
  store,
  local,
  destination,
  pageRefresh
}: AutomationsPageActionContext) {
  const { settings } = store
  const {
    selectAutomationId,
    selectedRowKeyRef,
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

  /** Runs one action on every row; one that fails stops none of the others. */
  const runOnRows = async (
    rows: readonly AutomationListRow[],
    action: (row: AutomationListRow) => Promise<AutomationDispatchResult<unknown>>,
    fromSelection: boolean
  ): Promise<void> => {
    const results = await Promise.all(rows.map(async (row) => ({ row, result: await action(row) })))
    const failed: { row: AutomationListRow; notice: AutomationActionNotice }[] = []
    for (const { row, result } of results) {
      if (result.ok) {
        invalidateRowHost(row.key, 'definition')
      } else {
        failed.push({ row, notice: result.notice })
      }
    }
    const first = failed[0]
    if (first && !fromSelection) {
      reportOwnerAction(first.row.key, first.notice)
    } else if (first) {
      const namesByReason = new Map<string, string[]>()
      for (const { row, notice } of failed) {
        const names = namesByReason.get(notice.message) ?? []
        namesByReason.set(notice.message, [...names, `“${row.automation.name}”`])
      }
      const lines = Array.from(namesByReason, ([reason, names]) => {
        const count = names.length - NAMES_SHOWN
        const shown = names.slice(0, NAMES_SHOWN)
        if (count > 0) {
          shown.push(translate('automations.batch.more', 'and {{count}} more', { count }))
        }
        return translate('automations.batch.failed', 'Couldn’t change {{names}}: {{reason}}', {
          names: shown.join(', '),
          reason
        })
      })
      reportOwnerAction(first.row.key, { ...first.notice, message: lines.join('\n') })
    } else if (rows[0]) {
      reportOwnerAction(rows[0].key, null)
    }
    await pageRefresh.refresh()
  }

  const setAutomationsEnabled = (
    rows: readonly AutomationListRow[],
    enabled: boolean,
    fromSelection = true
  ): Promise<void> =>
    runOnRows(
      rows,
      (row) => {
        const updates = automationSwitched(row.automation, enabled)
        return dispatchAutomationUpdate(
          automationDispatchContext,
          { rowKey: row.key, automationId: row.automation.id },
          updates,
          () => updateAutomationForTarget(row.automation, updates, automationHostTargetFor(row))
        )
      },
      fromSelection
    )

  const toggleAutomation = (row: AutomationListRow): Promise<void> =>
    setAutomationsEnabled([row], !row.automation.enabled, false)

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

  const deleteAutomations = (
    rows: readonly AutomationListRow[],
    fromSelection = true
  ): Promise<void> =>
    runOnRows(
      rows,
      async (row) => {
        const result = await dispatchAutomationDelete(
          automationDispatchContext,
          { rowKey: row.key, automationId: row.automation.id },
          () => deleteAutomationForTarget(row.automation, automationHostTargetFor(row))
        )
        // Why: the user may have opened another automation while this delete was pending.
        if (result.ok && selectedRowKeyRef.current === row.key) {
          selectAutomationId(null)
          setIsDetailOpen(false)
          setSelectedAutomationRunPageId(null)
          setActivePaneTab('overview')
        }
        return result
      },
      fromSelection
    )

  const persistDeleteAutomationPreference = (): void => {
    persistConfirmationSkipPreference('skipDeleteAutomationConfirm')
  }

  const requestDeleteAutomation = (row: AutomationListRow): void => {
    if (settings?.skipDeleteAutomationConfirm) {
      void deleteAutomations([row], false)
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
    await deleteAutomations([target], false)
  }

  return {
    toggleAutomation,
    setAutomationsEnabled,
    reviewSkippedSetup,
    deleteAutomations,
    requestDeleteAutomation,
    confirmDeleteAutomation
  }
}
