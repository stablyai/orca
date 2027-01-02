import { describe, expect, it } from 'vitest'
import type { AutomationUsageSummary } from '#shared/automations/history/automation-usage-summary'
import { makeAutomation, makeAutomationListRow } from '../automations-page-fixtures'
import {
  findPendingNavigationAutomation,
  listedAutomationRows,
  listedAutomationsFromResult
} from './automation-list-view'

function makeUsageSummary(overrides: Partial<AutomationUsageSummary> = {}): AutomationUsageSummary {
  return {
    knownRuns: 0,
    unavailableRuns: 1,
    inputTokens: 0,
    outputTokens: 0,
    cacheTokens: 0,
    reasoningOutputTokens: 0,
    totalTokens: 0,
    estimatedCostUsd: null,
    ...overrides
  }
}

describe('retained one-time wait visibility and pending navigation', () => {
  const regular = makeAutomation({ id: 'regular', name: 'Regular' })
  const healthyWait = makeAutomation({ id: 'healthy-wait', name: 'Healthy wait', once: {} })
  const failedWait = makeAutomation({ id: 'failed-wait', name: 'Failed wait', once: {} })
  const rerunningWait = makeAutomation({ id: 'rerunning-wait', name: 'Rerunning wait', once: {} })

  it('keeps retained waits in listedAutomationsFromResult while hiding healthy waits', () => {
    const listed = listedAutomationsFromResult({
      automations: [regular, healthyWait, failedWait, rerunningWait],
      items: [
        { automationId: regular.id, usageSummary: null },
        { automationId: healthyWait.id, usageSummary: null },
        { automationId: failedWait.id, usageSummary: { onceRetained: true } },
        { automationId: rerunningWait.id, usageSummary: { onceRetained: true } }
      ]
    })

    expect(listed.map((automation) => automation.id)).toEqual([
      regular.id,
      failedWait.id,
      rerunningWait.id
    ])
  })

  it('keeps retained waits in listedAutomationRows while hiding healthy waits', () => {
    const rows = [
      makeAutomationListRow({ hostStableKey: 'desktop', automation: regular }),
      makeAutomationListRow({ hostStableKey: 'desktop', automation: healthyWait }),
      makeAutomationListRow({
        hostStableKey: 'desktop',
        automation: failedWait,
        usageSummary: makeUsageSummary({
          lastRunAt: 100,
          lastRunStatus: 'dispatch_failed',
          onceRetained: true
        })
      }),
      makeAutomationListRow({
        hostStableKey: 'desktop',
        automation: rerunningWait,
        usageSummary: makeUsageSummary({
          lastRunAt: 200,
          lastRunStatus: 'dispatched',
          onceRetained: true
        })
      })
    ]

    expect(listedAutomationRows(rows).map((row) => row.automation.id)).toEqual([
      regular.id,
      failedWait.id,
      rerunningWait.id
    ])
  })

  it('resolves pending navigation for failed and rerunning waits from list or catalog row, never healthy waits', () => {
    const failedRow = makeAutomationListRow({
      hostStableKey: 'desktop',
      automation: failedWait,
      usageSummary: makeUsageSummary({
        lastRunAt: 100,
        lastRunStatus: 'dispatch_failed',
        onceRetained: true
      })
    })
    const rerunningRow = makeAutomationListRow({
      hostStableKey: 'desktop',
      automation: rerunningWait,
      usageSummary: makeUsageSummary({
        lastRunAt: 200,
        lastRunStatus: 'dispatched',
        onceRetained: true
      })
    })
    const healthyRow = makeAutomationListRow({
      hostStableKey: 'desktop',
      automation: healthyWait,
      usageSummary: null
    })

    expect(findPendingNavigationAutomation(failedWait.id, [regular, failedWait], undefined)).toBe(
      failedWait
    )
    expect(findPendingNavigationAutomation(failedWait.id, [regular], failedRow)).toBe(failedWait)
    expect(findPendingNavigationAutomation(rerunningWait.id, [regular], rerunningRow)).toBe(
      rerunningWait
    )
    expect(findPendingNavigationAutomation(healthyWait.id, [regular], healthyRow)).toBeUndefined()
  })
})
