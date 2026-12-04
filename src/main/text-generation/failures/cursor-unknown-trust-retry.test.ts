import { describe, expect, it } from 'vitest'
import { cursorUnknownTrustRetryPlan } from './cursor-unknown-trust-retry'

// Verbatim cursor-agent 2026.01.23 rejection of the flag Orca passes to skip the trust prompt.
const UNKNOWN_TRUST = {
  label: 'Cursor',
  exitCode: 1,
  stdout: '',
  stderr: "error: unknown option '--trust'\n"
}
const plan = (args: (string | { value: string; literal: true })[]) => ({
  binary: 'cursor-agent',
  args,
  stdinPayload: 'Name this workspace.',
  label: 'Cursor'
})
const ARGS = ['--print', '--mode', 'ask', '--trust', '--output-format', 'text', '--model', 'auto']

describe('cursorUnknownTrustRetryPlan', () => {
  it('drops --trust only when the CLI rejects it as unknown', () => {
    expect(cursorUnknownTrustRetryPlan(plan(ARGS), UNKNOWN_TRUST)?.args).toEqual([
      '--print',
      '--mode',
      'ask',
      '--output-format',
      'text',
      '--model',
      'auto'
    ])
  })

  it('keeps a literal task argument that spells --trust', () => {
    expect(
      cursorUnknownTrustRetryPlan(plan([{ value: '--trust', literal: true }]), UNKNOWN_TRUST)
    ).toBeNull()
  })

  it('leaves unrelated failures and successes alone', () => {
    for (const stderr of [
      "error: unknown option '--sandbox'",
      'Error: Workspace trust is required'
    ]) {
      expect(cursorUnknownTrustRetryPlan(plan(ARGS), { ...UNKNOWN_TRUST, stderr })).toBeNull()
    }
    expect(cursorUnknownTrustRetryPlan(plan(ARGS), { ...UNKNOWN_TRUST, exitCode: 0 })).toBeNull()
  })
})
