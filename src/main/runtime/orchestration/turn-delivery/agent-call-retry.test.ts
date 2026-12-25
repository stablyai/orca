import { describe, expect, it } from 'vitest'
import { isTransientAgentCallError, withTransientAgentCallRetry } from './agent-call-retry'
import { OrchestrationError } from '../orchestration-error'

function undelivered(failureKind: string): OrchestrationError {
  return new OrchestrationError('dispatch_preamble_undelivered', 'not delivered', { failureKind })
}

describe('isTransientAgentCallError', () => {
  it('retries a typed transient start failure', () => {
    expect(isTransientAgentCallError(undelivered('providerStartFailed'))).toBe(true)
    expect(isTransientAgentCallError(undelivered('queueFull'))).toBe(true)
  })

  it('leaves content, withdrawal, unknown and untyped failures alone', () => {
    // The agent refused the payload: resending the same card cannot help.
    expect(isTransientAgentCallError(undelivered('providerRejected'))).toBe(false)
    // A held/unknown turn may already have landed; a resend risks a duplicate.
    expect(isTransientAgentCallError(new OrchestrationError('operation_unknown', 'unknown'))).toBe(
      false
    )
    expect(isTransientAgentCallError(new Error('request_aborted'))).toBe(false)
  })
})

describe('withTransientAgentCallRetry', () => {
  it('retries a transient failure and returns the later success', async () => {
    let calls = 0
    const result = await withTransientAgentCallRetry(
      async () => {
        calls += 1
        if (calls < 3) {
          throw undelivered('providerStartFailed')
        }
        return 'accepted'
      },
      { attempts: 3, delayMs: 0 }
    )
    expect(result).toBe('accepted')
    expect(calls).toBe(3)
  })

  it('rethrows at once for a failure a fresh send cannot fix', async () => {
    let calls = 0
    await expect(
      withTransientAgentCallRetry(
        async () => {
          calls += 1
          throw undelivered('providerRejected')
        },
        { attempts: 3, delayMs: 0 }
      )
    ).rejects.toThrow('not delivered')
    expect(calls).toBe(1)
  })

  it('stops after the configured attempts and rethrows the last failure', async () => {
    let calls = 0
    await expect(
      withTransientAgentCallRetry(
        async () => {
          calls += 1
          throw undelivered('writeFailed')
        },
        { attempts: 2, delayMs: 0 }
      )
    ).rejects.toThrow('not delivered')
    expect(calls).toBe(2)
  })
})
