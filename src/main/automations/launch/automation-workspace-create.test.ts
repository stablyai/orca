import { describe, expect, it } from 'vitest'
import { buildHeadlessAutomationWorkspaceNaming } from './automation-workspace-create'

describe('buildHeadlessAutomationWorkspaceNaming', () => {
  it('folds accented letters in the run title', () => {
    expect(
      buildHeadlessAutomationWorkspaceNaming(
        { title: 'Café Łódź report', scheduledFor: Date.UTC(2026, 0, 2, 3, 4) },
        { kind: 'git' }
      )
    ).toEqual({ name: 'auto-cafe-lodz-report-20260102T0304' })
  })
})
