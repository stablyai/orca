import { describe, expect, it } from 'vitest'
import { AcpAgentError } from '../transport/acp-errors'
import { GEMINI_ACP_DIALECT } from './gemini-dialect'

describe('Gemini ACP dialect', () => {
  it('identifies HTTP 401 as requiring authentication', () => {
    expect(
      GEMINI_ACP_DIALECT.authenticationRequired?.(new AcpAgentError(401, 'Unauthorized'))
    ).toBe(true)
    expect(GEMINI_ACP_DIALECT.authenticationRequired?.(new AcpAgentError(403, 'Forbidden'))).toBe(
      false
    )
  })

  it('maps HTTP 429 prompt failures to rate_limit stopReason', () => {
    expect(
      GEMINI_ACP_DIALECT.promptFailure?.(
        new AcpAgentError(429, 'Quota exceeded'),
        1_700_000_000_000
      )
    ).toEqual({
      stopReason: 'rate_limit'
    })
    expect(
      GEMINI_ACP_DIALECT.promptFailure?.(
        new AcpAgentError(500, 'Internal error'),
        1_700_000_000_000
      )
    ).toBeUndefined()
  })

  it('declares linksFileMentions true', () => {
    expect(GEMINI_ACP_DIALECT.linksFileMentions).toBe(true)
  })
})
