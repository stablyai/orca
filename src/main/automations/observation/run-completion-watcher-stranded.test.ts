import { describe, expect, it } from 'vitest'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import { describeStrandedAutomationRun } from './run-completion-watcher'

const stranded = (status: AutomationRun['status']): string =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the function reads only `status`.
  describeStrandedAutomationRun({ status } as AutomationRun)

describe('describeStrandedAutomationRun', () => {
  it('warns that a claimed run may already have had effects', () => {
    expect(stranded('dispatching')).toContain('outcome is unknown')
  })

  it('does not claim unknown effects for a run that never launched', () => {
    expect(stranded('pending')).toBe('Orca stopped before this run could launch.')
  })
})
