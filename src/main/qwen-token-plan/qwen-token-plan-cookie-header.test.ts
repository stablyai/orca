import { describe, expect, it } from 'vitest'
import {
  normalizeQwenTokenPlanCookieHeader,
  readQwenTokenPlanCookieValue
} from './qwen-token-plan-cookie-header'

describe('normalizeQwenTokenPlanCookieHeader', () => {
  it('strips a leading Cookie: prefix and tidies separators', () => {
    expect(normalizeQwenTokenPlanCookieHeader('Cookie:  a=1 ;b=two;  cna=xyz')).toBe(
      'a=1; b=two; cna=xyz'
    )
  })

  it('rejects CR/LF so a pasted header cannot smuggle a second header', () => {
    expect(normalizeQwenTokenPlanCookieHeader('a=1\r\nX-Evil: 1')).toBeNull()
    expect(normalizeQwenTokenPlanCookieHeader('a=1\nb=2')).toBeNull()
  })

  it('rejects empty input, nameless pairs and non-token characters', () => {
    expect(normalizeQwenTokenPlanCookieHeader('   ')).toBeNull()
    expect(normalizeQwenTokenPlanCookieHeader('justtext')).toBeNull()
    expect(normalizeQwenTokenPlanCookieHeader('bad name=1')).toBeNull()
    expect(normalizeQwenTokenPlanCookieHeader('a=café')).toBeNull()
  })

  it('reads one cookie value back from the normalized header', () => {
    expect(readQwenTokenPlanCookieValue('a=1; cna=xyz=', 'cna')).toBe('xyz=')
    expect(readQwenTokenPlanCookieValue('a=1', 'cna')).toBeNull()
  })
})
