import { expect, it } from 'vitest'
import { summarizeAutomationRunUsage } from '../../../../../shared/automations/history/automation-usage-summary'
import { makeAutomationListRow, makeRun } from '../automations-page-fixtures'
import { automationListItemNeedsAttention } from './automation-list-groups'
import { buildAutomationListViewItems } from './automation-list-view'

it('keeps a failed run in Needs attention when a later overlapping trigger was skipped', () => {
  const earlier = makeRun({ status: 'dispatching' })
  const skipped = makeRun({
    id: 'overlap-skip',
    createdAt: earlier.createdAt + 1,
    status: 'skipped_unavailable',
    errorCode: 'earlierRunActive'
  })
  const itemFor = (status: 'dispatching' | 'dispatch_failed') => {
    const usageSummary = summarizeAutomationRunUsage([{ ...earlier, status }, skipped])
    return buildAutomationListViewItems({
      rows: [makeAutomationListRow({ usageSummary })],
      externalEntries: []
    })[0]
  }

  expect(automationListItemNeedsAttention(itemFor('dispatching'), () => false)).toBe(false)
  const failed = itemFor('dispatch_failed')
  expect(failed.lastRun.tone).toBe('skipped')
  expect(automationListItemNeedsAttention(failed, () => false)).toBe(true)
})
