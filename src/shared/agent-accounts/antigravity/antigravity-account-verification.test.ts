import { describe, expect, it } from 'vitest'
import {
  antigravityVerificationTarget,
  antigravityVerificationUrl,
  antigravityVerificationUrlFromLoginOutput,
  GOOGLE_ACCOUNT_VERIFICATION_HELP,
  isAntigravityVerificationNotice,
  isAntigravityVerificationRequiredText
} from './antigravity-account-verification'

const SUCCESS =
  'https%3A%2F%2Fdevelopers.google.com%2Fgemini-code-assist%2Fauth%2Fauth_success_gemini'
const URL = `https://accounts.google.com/v3/signin/continue?plt=example&continue=${SUCCESS}`

describe('antigravityVerificationUrl', () => {
  it('reads only the explicit Google verification challenge with its official return address', () => {
    expect(antigravityVerificationUrl(`Details: [map[validation_url:${URL}]]`)).toBe(URL)
    expect(antigravityVerificationUrl(`{"validation_url":"${URL}"}`)).toBe(URL)
    expect(
      antigravityVerificationUrl(
        `{"validation_url":"https://accounts.google.com/v3/signin/continue?plt=example\\u0026continue=${SUCCESS}"}`
      )
    ).toBe(URL)
    expect(antigravityVerificationUrl(`{validation_url:${URL},reason:VALIDATION_REQUIRED}`)).toBe(
      URL
    )
    expect(antigravityVerificationUrl(`See ${URL}`)).toBeNull()
    expect(
      antigravityVerificationUrl(
        `validation_url:${URL.replace('accounts.google.com', 'example.com')}`
      )
    ).toBeNull()
    expect(
      antigravityVerificationUrl(`validation_url:${URL.replace('https://', 'http://')}`)
    ).toBeNull()
    expect(antigravityVerificationUrl('validation_url:javascript:alert(1)')).toBeNull()
    expect(
      antigravityVerificationUrl(
        `validation_url:${URL.replace('accounts.google.com', 'user@accounts.google.com')}`
      )
    ).toBeNull()
    expect(
      antigravityVerificationUrl(
        `validation_url:${URL.replace('accounts.google.com', 'accounts.google.com:8443')}`
      )
    ).toBeNull()
    expect(antigravityVerificationUrl(`validation_url:${URL}#frag`)).toBeNull()
    expect(
      antigravityVerificationUrl(
        `{"validation_url":"https://accounts.google.com\\u002f@example.com/v3/signin/continue?plt=example\\u0026continue=${SUCCESS}"}`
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

  it('accepts the authuser account index Google appends to the challenge', () => {
    const reported = `https://accounts.google.com/v3/signin/continue?plt=example&continue=https://developers.google.com/gemini-code-assist/auth/auth_success_gemini&sarp=1&scc=1&flowName=GlifWebSignIn&authuser`
    expect(
      antigravityVerificationUrl(
        `Details: [map[reason:VALIDATION_REQUIRED validation_url:${reported}]]`
      )
    ).toBe(reported)
    expect(antigravityVerificationUrl(`validation_url:${URL}&authuser=1`)).toBe(`${URL}&authuser=1`)
  })

  it('falls back to Google Account Help when the frame lacks a trusted challenge or is truncated', () => {
    expect(
      antigravityVerificationTarget({
        kind: 'failure-notice',
        payload: { head: `Details: [map[validation_url:${URL}]]`, truncated: false }
      })
    ).toEqual({ kind: 'verify', href: URL, host: 'accounts.google.com' })

    expect(
      antigravityVerificationTarget({
        kind: 'failure-notice',
        payload: { head: `Details: [map[validation_url:${URL}]]`, truncated: true }
      })
    ).toEqual({
      kind: 'help',
      href: GOOGLE_ACCOUNT_VERIFICATION_HELP,
      host: 'support.google.com'
    })

    expect(
      antigravityVerificationTarget({
        kind: 'failure-notice',
        payload: { head: 'validation_url:https://evil.example/verify', truncated: false }
      })
    ).toEqual({
      kind: 'help',
      href: GOOGLE_ACCOUNT_VERIFICATION_HELP,
      host: 'support.google.com'
    })
  })

  it('matches only short standalone verification notices', () => {
    expect(isAntigravityVerificationNotice('⚠ Verification Required')).toBe(true)
    expect(isAntigravityVerificationNotice('\n\u26a0\ufe0f Verification Required\n')).toBe(true)
    expect(isAntigravityVerificationNotice('⚠ Verification Required happens when locked.')).toBe(
      false
    )
    expect(isAntigravityVerificationNotice(`⚠ Verification Required${' '.repeat(300)}`)).toBe(false)
  })

  it('extracts only trusted Google verification URLs from agy login output', () => {
    const challenge =
      'https://accounts.google.com/v3/signin/continue?plt=AKgnsbExample&continue=https://developers.google.com/gemini-code-assist/auth/auth_success_gemini&sarp=1&scc=1&flowName=GlifWebSignIn&authuser'
    expect(
      antigravityVerificationUrlFromLoginOutput(
        `Account verification is required for your personal Antigravity plan.\nVerify:\n${challenge}\nVerification links expire after a few minutes.`
      )
    ).toBe(challenge)
    expect(
      antigravityVerificationUrlFromLoginOutput(
        'Verify:\nhttps://evil.example/v3/signin/continue?plt=AKgnsb&continue=https://developers.google.com/gemini-code-assist/auth/auth_success_gemini'
      )
    ).toBeNull()
    expect(
      antigravityVerificationUrlFromLoginOutput(
        'Verify:\nhttps://accounts.google.com/v3/signin/continue?plt=AKgnsb&continue=https://evil.example'
      )
    ).toBeNull()
    // A rejected structured validation_url must never fall back to a shortened plain-text match.
    expect(
      antigravityVerificationUrlFromLoginOutput(
        '{"validation_url":"https://accounts.google.com/v3/signin/continue?plt=AKgnsb&continue=https://developers.google.com/gemini-code-assist/auth/auth_success_gemini,unexpected"}'
      )
    ).toBeNull()
    expect(
      isAntigravityVerificationRequiredText(
        'Account verification is required for your personal Antigravity plan. Verify your account to continue.'
      )
    ).toBe(true)
    expect(isAntigravityVerificationRequiredText('token exchange failed: dial tcp timeout')).toBe(
      false
    )
  })
})
