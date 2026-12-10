import { describe, expect, it } from 'vitest'
import { AcpAgentError, AcpAuthRequiredError } from '../transport/acp-errors'
import { acpAuthenticationRequired, acpPromptFailureEnding } from '../turns/acp-prompt-failure'
import { GEMINI_ACP_DIALECT } from './gemini-dialect'

// Gemini CLI 0.68.0's answer to session/new for a signed-in personal Google account it no longer serves.
const RETIRED_TIER_MESSAGE =
  'This client is no longer supported for Gemini Code Assist for individuals. To continue using Gemini, please migrate to the Antigravity suite of products: https://antigravity.google'

describe('GEMINI_ACP_DIALECT sign-in classification', () => {
  it('does not ask a signed-in user to sign in again when Google refuses the account', () => {
    const refusal = new AcpAuthRequiredError(RETIRED_TIER_MESSAGE)
    expect(acpAuthenticationRequired(GEMINI_ACP_DIALECT, refusal)).toBe(false)
    expect(acpPromptFailureEnding(GEMINI_ACP_DIALECT, refusal, 0).notSignedIn).toBe(false)
  })

  it('still treats a real sign-out as needing sign-in', () => {
    expect(
      acpAuthenticationRequired(
        GEMINI_ACP_DIALECT,
        new AcpAuthRequiredError('Authentication required')
      )
    ).toBe(true)
    expect(
      acpAuthenticationRequired(GEMINI_ACP_DIALECT, new AcpAgentError(401, 'Unauthorized'))
    ).toBe(true)
  })

  it('leaves other agents reading the same words as a sign-in refusal', () => {
    expect(acpAuthenticationRequired({}, new AcpAuthRequiredError(RETIRED_TIER_MESSAGE))).toBe(true)
  })
})
