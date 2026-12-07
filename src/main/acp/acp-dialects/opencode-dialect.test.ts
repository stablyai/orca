import { describe, expect, it } from 'vitest'
import { AcpAgentError } from '../transport/acp-errors'
import { OPENCODE_ACP_DIALECT } from './opencode-dialect'

const AT = Date.UTC(2026, 10, 30, 16, 44, 0)

describe('OpenCode rate-limit promptFailure', () => {
  it('falls back to retryAfterMs when resetsAt is unusable', () => {
    const zeroReset = new AcpAgentError(-32603, 'Rate limit exceeded', {
      errorName: 'provider.rate-limit',
      resetsAt: 0,
      retryAfterMs: 30_000
    })
    expect(OPENCODE_ACP_DIALECT.promptFailure?.(zeroReset, AT)).toEqual({
      stopReason: 'rate_limit',
      usageLimit: { resetsAt: AT + 30_000 }
    })

    const farFutureReset = new AcpAgentError(-32603, 'Quota exceeded', {
      errorName: 'provider.quota',
      resetsAt: AT + 40 * 24 * 60 * 60_000,
      retryAfterMs: 60_000
    })
    expect(OPENCODE_ACP_DIALECT.promptFailure?.(farFutureReset, AT)).toEqual({
      stopReason: 'rate_limit',
      usageLimit: { resetsAt: AT + 60_000 }
    })
  })

  it('prefers a valid resetsAt over retryAfterMs', () => {
    const validReset = new AcpAgentError(-32603, 'Rate limit exceeded', {
      errorName: 'provider.rate-limit',
      resetsAt: AT + 120_000,
      retryAfterMs: 30_000
    })
    expect(OPENCODE_ACP_DIALECT.promptFailure?.(validReset, AT)).toEqual({
      stopReason: 'rate_limit',
      usageLimit: { resetsAt: AT + 120_000 }
    })
  })
})
