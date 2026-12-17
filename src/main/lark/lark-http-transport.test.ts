import { describe, expect, it } from 'vitest'
import { isLarkQuotaExceededError, isLarkTransientError, LarkApiError } from './lark-http-transport'

const apiError = (httpStatus: number, code: number | null) =>
  new LarkApiError({
    httpStatus,
    code,
    apiMessage: 'test error',
    path: '/open-apis/im/v1/messages'
  })

describe('lark-http-transport error classifiers', () => {
  it('treats monthly quota exhaustion (99991403) as non-transient despite HTTP 429', () => {
    expect(isLarkTransientError(apiError(429, 99991403))).toBe(false)
    expect(isLarkTransientError(apiError(429, 99991400))).toBe(true)
    expect(isLarkTransientError(apiError(429, null))).toBe(true)
    expect(isLarkTransientError(apiError(500, null))).toBe(true)
  })

  it('identifies quota exceeded errors by code 99991403', () => {
    expect(isLarkQuotaExceededError(apiError(429, 99991403))).toBe(true)
    expect(isLarkQuotaExceededError(apiError(200, 99991403))).toBe(true)
    expect(isLarkQuotaExceededError(apiError(429, 99991400))).toBe(false)
    expect(isLarkQuotaExceededError(new Error('other'))).toBe(false)
  })
})
