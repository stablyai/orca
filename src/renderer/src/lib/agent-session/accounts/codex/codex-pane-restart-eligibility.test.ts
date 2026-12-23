import { describe, expect, it } from 'vitest'
import { isCodexRestartEligiblePane } from './codex-pane-restart-eligibility'

describe('isCodexRestartEligiblePane', () => {
  it('does not treat an unrelated Bun program as a Codex wrapper', () => {
    const inspection = (foregroundProcess: string) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the helper reads only the foreground fields inspected here.
      ({ foregroundProcess, hasChildProcesses: true }) as never
    expect(
      isCodexRestartEligiblePane({ inspection: inspection('bun'), launchAgent: 'codex' })
    ).toBe(false)
    expect(
      isCodexRestartEligiblePane({ inspection: inspection('node'), launchAgent: 'codex' })
    ).toBe(true)
  })
})
