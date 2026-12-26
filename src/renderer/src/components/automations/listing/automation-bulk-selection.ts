import type { AutomationRowAction } from '../hosts/automation-captured-owner'
import type { AutomationListRow } from './automation-list-row-identity'

export type BulkAutomationSelectionSummary = {
  pausableRows: AutomationListRow[]
  resumableRows: AutomationListRow[]
  deletableRows: AutomationListRow[]
}

export function summarizeBulkAutomationSelection(
  rows: readonly AutomationListRow[],
  isActionEnabled: (row: AutomationListRow, action: AutomationRowAction) => boolean
): BulkAutomationSelectionSummary {
  const pausableRows: AutomationListRow[] = []
  const resumableRows: AutomationListRow[] = []
  const deletableRows: AutomationListRow[] = []
  for (const row of rows) {
    if (isActionEnabled(row, 'toggle')) {
      if (row.automation.enabled) {
        pausableRows.push(row)
      } else {
        resumableRows.push(row)
      }
    }
    if (isActionEnabled(row, 'delete')) {
      deletableRows.push(row)
    }
  }
  return { pausableRows, resumableRows, deletableRows }
}
