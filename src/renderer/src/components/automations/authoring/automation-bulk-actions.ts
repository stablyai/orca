import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import {
  deleteAutomationForTarget,
  updateAutomationForTarget
} from '../hosts/automation-host-client'
import {
  dispatchAutomationDelete,
  dispatchAutomationUpdate,
  type AutomationActionNotice
} from '../hosts/automation-row-action-dispatch'
import type { AutomationListRow } from '../listing/automation-list-row-identity'
import type { AutomationsPageActionContext } from '../automations-page-action-context'

export function createAutomationBulkActions({
  local,
  destination,
  pageRefresh
}: AutomationsPageActionContext) {
  const {
    selectAutomationId,
    selectedRowKeyRef,
    setSelectedAutomationRunPageId,
    setActivePaneTab,
    setIsDetailOpen,
    bulkDeleteTargets,
    setBulkDeleteTargets,
    setIsBulkActionPending,
    bulkActionInFlightRef
  } = local
  const {
    automationHostTargetFor,
    automationDispatchContext,
    reportOwnerAction,
    invalidateRowHost
  } = destination

  const setAutomationsEnabled = async (
    rows: readonly AutomationListRow[],
    enabled: boolean
  ): Promise<boolean> => {
    const targets = rows.filter((row) => row.automation.enabled !== enabled)
    if (targets.length === 0 || bulkActionInFlightRef.current) {
      return false
    }
    bulkActionInFlightRef.current = true
    setIsBulkActionPending(true)
    let succeededCount = 0
    let failedCount = 0
    let firstFailure: { rowKey: string; notice: AutomationActionNotice } | null = null
    try {
      for (const row of targets) {
        const result = await dispatchAutomationUpdate(
          automationDispatchContext,
          { rowKey: row.key, automationId: row.automation.id },
          { enabled },
          () => updateAutomationForTarget(row.automation, { enabled }, automationHostTargetFor(row))
        )
        if (result.ok) {
          succeededCount += 1
          invalidateRowHost(row.key, 'definition')
        } else {
          failedCount += 1
          // Prefer surfacing an owner/recovery notice over a generic write failure.
          if (
            !firstFailure ||
            (firstFailure.notice.severity !== 'owner' && result.notice.severity === 'owner')
          ) {
            firstFailure = { rowKey: row.key, notice: result.notice }
          }
        }
      }
      if (firstFailure) {
        reportOwnerAction(firstFailure.rowKey, firstFailure.notice)
      } else if (succeededCount > 0) {
        reportOwnerAction(targets[0]!.key, null)
      }
      await pageRefresh.refresh()
      if (succeededCount > 0 && failedCount === 0) {
        toast.success(
          enabled
            ? translate('automations.bulk.resumed', 'Resumed {{count}} automations', {
                count: succeededCount,
                defaultValue_one: 'Resumed {{count}} automation'
              })
            : translate('automations.bulk.paused', 'Paused {{count}} automations', {
                count: succeededCount,
                defaultValue_one: 'Paused {{count}} automation'
              })
        )
      } else if (succeededCount > 0 && failedCount > 0) {
        toast.error(
          enabled
            ? translate(
                'automations.bulk.resumedPartial',
                'Resumed {{succeeded}}, {{failed}} failed',
                {
                  succeeded: succeededCount,
                  failed: failedCount
                }
              )
            : translate(
                'automations.bulk.pausedPartial',
                'Paused {{succeeded}}, {{failed}} failed',
                {
                  succeeded: succeededCount,
                  failed: failedCount
                }
              )
        )
      }
      return succeededCount > 0 && failedCount === 0
    } finally {
      bulkActionInFlightRef.current = false
      setIsBulkActionPending(false)
    }
  }

  const requestBulkDeleteAutomations = (rows: readonly AutomationListRow[]): void => {
    if (rows.length === 0 || bulkActionInFlightRef.current) {
      return
    }
    setBulkDeleteTargets([...rows])
  }

  const confirmBulkDeleteAutomations = async (): Promise<void> => {
    if (!bulkDeleteTargets || bulkDeleteTargets.length === 0 || bulkActionInFlightRef.current) {
      return
    }
    const targets = bulkDeleteTargets
    setBulkDeleteTargets(null)
    bulkActionInFlightRef.current = true
    setIsBulkActionPending(true)
    let succeededCount = 0
    let failedCount = 0
    let firstFailure: { rowKey: string; notice: AutomationActionNotice } | null = null
    try {
      for (const row of targets) {
        const result = await dispatchAutomationDelete(
          automationDispatchContext,
          { rowKey: row.key, automationId: row.automation.id },
          () => deleteAutomationForTarget(row.automation, automationHostTargetFor(row))
        )
        if (result.ok) {
          succeededCount += 1
          if (selectedRowKeyRef.current === row.key) {
            selectAutomationId(null)
            setIsDetailOpen(false)
            setSelectedAutomationRunPageId(null)
            setActivePaneTab('overview')
          }
          invalidateRowHost(row.key, 'definition')
        } else {
          failedCount += 1
          if (
            !firstFailure ||
            (firstFailure.notice.severity !== 'owner' && result.notice.severity === 'owner')
          ) {
            firstFailure = { rowKey: row.key, notice: result.notice }
          }
        }
      }
      if (firstFailure) {
        reportOwnerAction(firstFailure.rowKey, firstFailure.notice)
      } else if (succeededCount > 0) {
        reportOwnerAction(targets[0]!.key, null)
      }
      await pageRefresh.refresh()
      if (succeededCount > 0 && failedCount === 0) {
        toast.success(
          translate('automations.bulk.deleted', 'Deleted {{count}} automations', {
            count: succeededCount,
            defaultValue_one: 'Deleted {{count}} automation'
          })
        )
      } else if (succeededCount > 0 && failedCount > 0) {
        toast.error(
          translate('automations.bulk.deletedPartial', 'Deleted {{succeeded}}, {{failed}} failed', {
            succeeded: succeededCount,
            failed: failedCount
          })
        )
      }
    } finally {
      bulkActionInFlightRef.current = false
      setIsBulkActionPending(false)
    }
  }

  return {
    setAutomationsEnabled,
    requestBulkDeleteAutomations,
    confirmBulkDeleteAutomations
  }
}
