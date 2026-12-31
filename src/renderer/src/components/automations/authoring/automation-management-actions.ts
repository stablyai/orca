import {
  deleteAutomationForTarget,
  updateAutomationForTarget
} from '../hosts/automation-host-client'
import type { AutomationUpdateInput } from '#shared/automations/automation-definition'
import {
  dispatchAutomationDelete,
  dispatchAutomationUpdate,
  type AutomationDispatchResult
} from '../hosts/automation-row-action-dispatch'
import { persistConfirmationSkipPreference } from '@/lib/confirmation/confirmation-skip-preference'
import type { AutomationListRow } from '../listing/automation-list-row-identity'
import type { AutomationsPageActionContext } from '../automations-page-action-context'
import type { SetupTrustMismatch } from '#shared/worktree/create-types'
import { reviewAutomationSkippedSetup } from './automation-setup-review'
import { translate } from '@/i18n/i18n'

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

  /** Runs one action on every row; one that fails stops none of the others. */
  const runOnRows = async (
    rows: readonly AutomationListRow[],
    action: (row: AutomationListRow) => Promise<AutomationDispatchResult<unknown>>
  ): Promise<void> => {
    const results = await Promise.all(
      rows.map(async (row) => {
        const result = await action(row)
        if (result.ok) {
          invalidateRowHost(row.key, 'definition')
        }
        return { row, result }
      })
    )
    const failed = results.flatMap(({ row, result }) =>
      result.ok ? [] : [{ row, notice: result.notice }]
    )
    const first = failed[0]
    if (first) {
      reportOwnerAction(
        first.row.key,
        rows.length === 1
          ? first.notice
          : {
              ...first.notice,
              message: translate(
                'automations.batch.failed',
                'Couldn’t change {{names}}: {{reason}}',
                {
                  names: failed.map(({ row }) => `“${row.automation.name}”`).join(', '),
                  reason: first.notice.message
                }
              )
            }
      )
    } else if (rows[0]) {
      reportOwnerAction(rows[0].key, null)
    }
    await pageRefresh.refresh()
  }

  const setAutomationsEnabled = (
    rows: readonly AutomationListRow[],
    enabled: boolean
  ): Promise<void> =>
    runOnRows(rows, (row) =>
      dispatchAutomationUpdate(
        automationDispatchContext,
        { rowKey: row.key, automationId: row.automation.id },
        { enabled },
        () => updateAutomationForTarget(row.automation, { enabled }, automationHostTargetFor(row))
      )
    )

  const toggleAutomation = (row: AutomationListRow): Promise<void> =>
    setAutomationsEnabled([row], !row.automation.enabled)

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

  const deleteAutomations = (rows: readonly AutomationListRow[]): Promise<void> =>
    runOnRows(rows, async (row) => {
      const result = await dispatchAutomationDelete(
        automationDispatchContext,
        { rowKey: row.key, automationId: row.automation.id },
        () => deleteAutomationForTarget(row.automation, automationHostTargetFor(row))
      )
      if (result.ok && selectedRowKey === row.key) {
        selectAutomationId(null)
        setIsDetailOpen(false)
        setSelectedAutomationRunPageId(null)
        setActivePaneTab('overview')
      }
      return result
    })

  const persistDeleteAutomationPreference = (): void => {
    persistConfirmationSkipPreference('skipDeleteAutomationConfirm')
  }

  const requestDeleteAutomation = (row: AutomationListRow): void => {
    if (settings?.skipDeleteAutomationConfirm) {
      void deleteAutomations([row])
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
    await deleteAutomations([target])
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
