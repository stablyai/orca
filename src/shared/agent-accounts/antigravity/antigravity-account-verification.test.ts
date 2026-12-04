import { describe, expect, it } from 'vitest'
import { antigravityVerificationUrl } from './antigravity-account-verification'

const SUCCESS =
  'https%3A%2F%2Fdevelopers.google.com%2Fgemini-code-assist%2Fauth%2Fauth_success_gemini'
const URL = `https://accounts.google.com/v3/signin/continue?plt=example&continue=${SUCCESS}`

describe('antigravityVerificationUrl', () => {
  it('reads only the explicit Google verification challenge with its official return address', () => {
    expect(antigravityVerificationUrl(`Details: [map[validation_url:${URL}]]`)).toBe(URL)
    expect(antigravityVerificationUrl(`{"validation_url":"${URL}"}`)).toBe(URL)
    expect(antigravityVerificationUrl(`See ${URL}`)).toBeNull()
    expect(
      antigravityVerificationUrl(
        `validation_url:${URL.replace('accounts.google.com', 'example.com')}`
      )
    ).toBeNull()
    expect(
      antigravityVerificationUrl(
        `validation_url:${URL.replace(SUCCESS, 'https%3A%2F%2Fexample.com')}`
      )
    ).toBeNull()
    expect(
      antigravityVerificationUrl(`validation_url:${URL}&continue=https://example.com`)
    ).toBeNull()
  })
})
