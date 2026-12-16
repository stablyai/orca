import { expect, it } from 'vitest'
import { AcpAgentError } from '../transport/acp-errors'
import { AREAL_ACP_DIALECT as dialect } from './areal-dialect'

it('only retries resetting limits, even when a quota refusal came from HTTP 429', () => {
  const failure = (data: unknown) =>
    dialect.promptFailure?.(new AcpAgentError(-32603, 'HTTP 429', data), 1000)
  const limit = { code: 'rate_limit_exceeded', permanent: false }
  expect(failure({ ...limit, retryAfterMs: 1500 })).toEqual({
    stopReason: 'rate_limit',
    usageLimit: { resetsAt: 2500 }
  })
  expect(failure({ ...limit, resetsAt: 8000 })).toMatchObject({ usageLimit: { resetsAt: 8000 } })
  expect(failure(limit)).toEqual({ stopReason: 'rate_limit' })
  expect(failure({ code: 'insufficient_quota', permanent: true })).toMatchObject({
    stopReason: 'error'
  })
  expect(failure({ ...limit, permanent: true })).toMatchObject({ stopReason: 'error' })
  expect(failure({ code: 'execution_error', permanent: false })).toBeUndefined()
})

it('offers sign-in for credential failures', () => {
  const auth = new AcpAgentError(-32000, 'Authentication required', {
    code: 'authentication_required'
  })
  expect(dialect.authenticationRequired?.(auth)).toBe(true)
  expect(dialect.promptFailure?.(auth, 1)).toMatchObject({ notSignedIn: true })
})

it('keeps a busy session or one in another folder but allows replacement of a missing session', () => {
  const sessionError = (code: string) =>
    new AcpAgentError(-32002, 'Session error', { code, sessionId: 'a' })
  const elsewhere = sessionError('session_in_other_folder')
  expect(dialect.sessionInOtherFolder?.(elsewhere, 'a', 'folder')).toBe(true)
  expect(dialect.sessionLost?.(elsewhere, 'a')).toBe(false)
  expect(dialect.reopenRefusedKeepSession?.(elsewhere)).toBe(true)
  const busy = new AcpAgentError(-32600, 'Session is busy', {
    code: 'session_busy',
    sessionId: 'a'
  })
  expect(dialect.sessionLost?.(busy, 'a')).toBe(false)
  expect(dialect.reopenRefusedKeepSession?.(busy)).toBe(true)
  const missing = sessionError('session_not_found')
  expect(dialect.reopenRefusedKeepSession?.(missing)).toBe(false)
  expect(dialect.sessionLost?.(missing, 'a')).toBe(true)
  expect(dialect.sessionLost?.(missing, 'b')).toBe(false)
})
