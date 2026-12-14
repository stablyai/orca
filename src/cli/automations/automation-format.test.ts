import { describe, expect, it } from 'vitest'
import type { AutomationRun } from '../../shared/automations/history/automation-run'
import { formatAutomationRunsPage } from './automation-runs-page-format'

describe('formatAutomationRunsPage', () => {
  it('keeps the automation filter and page size in the next-page command', () => {
    const run = {
      id: 'run-1',
      automationId: 'automation-1',
      title: 'Daily review',
      scheduledFor: 1_795_219_200_000,
      status: 'completed',
      trigger: 'manual',
      workspaceId: null,
      sessionKind: 'terminal',
      chatSessionId: null,
      terminalSessionId: null,
      terminalPaneKey: null,
      terminalPtyId: null,
      outputSnapshot: null,
      precheckResult: null,
      usage: null,
      error: null,
      startedAt: null,
      dispatchedAt: null,
      createdAt: 1_795_219_200_000
    } satisfies AutomationRun

    expect(
      formatAutomationRunsPage({ runs: [run], nextCursor: 'cursor-2' }, 'automation-1', 10)
    ).toContain('Next page: --id automation-1 --limit 10 --cursor cursor-2')
  })
})
