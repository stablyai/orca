import { expect, it } from 'vitest'
import {
  summarizeAutomationRunUsage,
  type AutomationUsageSummary
} from '../../../../../shared/automations/history/automation-usage-summary'
import { pendingAutomationSetupReviewFromSummary } from '../authoring/automation-setup-review'
import { makeAutomation, makeAutomationListRow, makeRun } from '../automations-page-fixtures'
import { automationListItemNeedsAttention } from './automation-list-groups'
import { buildAutomationListViewItems } from './automation-list-view'

function listItem(usageSummary: AutomationUsageSummary, automation = makeAutomation()) {
  return buildAutomationListViewItems({
    rows: [makeAutomationListRow({ automation, usageSummary })],
    externalEntries: []
  })[0]
}

it('keeps a failed run in Needs attention when a later overlapping trigger was skipped', () => {
  const earlier = makeRun({ status: 'dispatching' })
  const skipped = makeRun({
    id: 'overlap-skip',
    createdAt: earlier.createdAt + 1,
    status: 'skipped_unavailable',
    errorCode: 'earlierRunActive'
  })
  const itemFor = (status: 'dispatching' | 'dispatch_failed') =>
    listItem(summarizeAutomationRunUsage([{ ...earlier, status }, skipped]))

  expect(automationListItemNeedsAttention(itemFor('dispatching'), () => false)).toBe(false)
  const failed = itemFor('dispatch_failed')
  expect(failed.lastRun.tone).toBe('skipped')
  expect(automationListItemNeedsAttention(failed, () => false)).toBe(true)
})

it('keeps a pending setup review and its content when an overlapping trigger was skipped', () => {
  const automation = makeAutomation({ setupDecision: 'run', setupTrustHash: 'approved-hash' })
  const content = { contentHash: 'changed-hash', scriptContent: 'pnpm install' }
  const earlier = makeRun({ setupSkippedReason: 'setup-changed', setupSkippedContent: content })
  const skipped = makeRun({
    id: 'overlap-skip',
    createdAt: earlier.createdAt + 1,
    status: 'skipped_unavailable',
    errorCode: 'earlierRunActive'
  })
  const summary = summarizeAutomationRunUsage([earlier, skipped])

  expect(pendingAutomationSetupReviewFromSummary(automation, summary)).toEqual({ content })
  const item = listItem(summary, automation)
  expect(item.lastRun.tone).toBe('skipped')
  expect(automationListItemNeedsAttention(item, () => false)).toBe(true)
})

it('uses run numbers to keep a same-millisecond failure in Needs attention', () => {
  const runs = [
    makeRun({ id: 'run-1', runNumber: 1, status: 'completed' }),
    makeRun({
      id: 'run-3',
      runNumber: 3,
      status: 'skipped_unavailable',
      errorCode: 'earlierRunActive'
    }),
    makeRun({ id: 'run-2', runNumber: 2, status: 'dispatch_failed' })
  ]
  const item = listItem(summarizeAutomationRunUsage(runs))

  expect(automationListItemNeedsAttention(item, () => false)).toBe(true)
  expect(item.lastRun.tone).toBe('skipped')
})
