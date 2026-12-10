import { describe, expect, it } from 'vitest'
import { OPENCODE_ACP_DIALECT } from '../../acp/acp-dialects/opencode-dialect'
import { AcpAuthRequiredError } from '../../acp/transport/acp-errors'
import { acpPromptFailureEnding } from '../../acp/turns/acp-prompt-failure'
import { nativePromptError } from './opencode-acp-connection'

// OpenCode's ACP answers a provider.auth failure with a bare auth refusal.
const AUTH_REFUSAL = new AcpAuthRequiredError('provider authentication required', {})

function ending(message: string, status?: number) {
  const failure = {
    inputId: 'msg_01',
    type: 'provider.auth',
    message,
    ...(status === undefined ? {} : { status })
  }
  return acpPromptFailureEnding(OPENCODE_ACP_DIALECT, nativePromptError(failure, AUTH_REFUSAL), 1)
}

describe('nativePromptError', () => {
  it("ends a relay's credit shortfall as the provider's failure", () => {
    const message = 'pre-consume quota failed, user quota: $0.656434, need quota: $0.659410'
    expect(ending(message, 401)).toMatchObject({
      stopReason: 'error',
      providerFailure: true,
      notSignedIn: false,
      failureDetail: message
    })
  })

  it('ends a genuine 401 as not signed in', () => {
    const result = ending('Unauthenticated', 401)
    expect(result.notSignedIn).toBe(true)
    expect(result.providerFailure).toBeUndefined()
  })

  it('ends a provider.auth failure without status as not signed in', () => {
    expect(ending('Authentication required').notSignedIn).toBe(true)
  })
})
