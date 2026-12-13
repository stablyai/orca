import { describe, expect, it } from 'vitest'
import { buildHeadlessAutomationWorkspaceName } from './automation-workspace-create'

describe('buildHeadlessAutomationWorkspaceName', () => {
  it('folds accented letters in the run title', () => {
    expect(
      buildHeadlessAutomationWorkspaceName('Café Łódź report', Date.UTC(2026, 0, 2, 3, 4))
    ).toBe('auto-cafe-lodz-report-20260102T0304')
  })
})
