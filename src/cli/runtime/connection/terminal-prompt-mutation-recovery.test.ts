import { describe, expect, it } from 'vitest'
import { formatCliError } from '../../output/cli-error'
import { attachDurableMutationRecovery } from './terminal-prompt-mutation-recovery'
import { RuntimeClientError } from './types'

const recover = (code: string, data?: unknown) =>
  formatCliError(
    attachDurableMutationRecovery(
      new RuntimeClientError(code, code, data),
      'request-1',
      undefined,
      'terminal.send'
    )
  )

describe('terminal prompt refusal recovery', () => {
  it('offers the retry ID only when the host may have written the prompt', () => {
    expect(recover('terminal_not_writable', { effectsApplied: false })).toBe(
      'The terminal is not accepting input; its process may have exited.'
    )
    expect(recover('terminal_not_writable')).toMatch(
      /^The terminal is not accepting input; its process may have exited\. .*Re-issue the exact command with --retry-request request-1/
    )
  })

  it('keeps the permission prompt hint on a refusal that applied nothing', () => {
    const message = recover('agent_prompt_blocked', { effectsApplied: false })
    expect(message).toContain('a person answers it with separate --text and --enter sends')
    expect(message).not.toContain('--retry-request')
  })
})
