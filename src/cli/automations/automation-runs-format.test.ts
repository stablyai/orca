import { describe, expect, it } from 'vitest'
import type { AutomationRun } from '../../shared/automations/history/automation-run'
import { formatAutomationRunsPage } from './automation-runs-format'

const run: AutomationRun = {
  id: 'run-1',
  automationId: 'automation-1',
  title: 'Nightly',
  scheduledFor: Date.parse('2026-12-14T09:00:00Z'),
  status: 'completed',
  trigger: 'scheduled',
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
  createdAt: Date.parse('2026-12-14T09:00:00Z')
}

describe('formatAutomationRunsPage', () => {
  it('keeps the automation and page size on the next-page hint', () => {
    const page = formatAutomationRunsPage(
      { runs: [run], nextCursor: 'cursor-2' },
      { automationId: 'automation-1', limit: 10 }
    )
    expect(page.endsWith('Next page: --id automation-1 --limit 10 --cursor cursor-2')).toBe(true)
  })

  it('prints only the cursor when the user passed no filter or limit', () => {
    const page = formatAutomationRunsPage({ runs: [run], nextCursor: 'cursor-2' })
    expect(page.endsWith('Next page: --cursor cursor-2')).toBe(true)
  })
})
