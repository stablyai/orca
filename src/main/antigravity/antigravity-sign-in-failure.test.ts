import { expect, it } from 'vitest'
import { agyLoginFailure, agyLoginLogSummary, SIGN_IN_FAILED } from './antigravity-sign-in-failure'

it('redacts tokens, sensitive URLs, and emails from both UI errors and log summaries', () => {
  const leaky =
    'Unable to sign in as alice.smith+dev@example.com. Bearer ya29.secretAccessToken123 ' +
    'refresh 1//0gRefreshSecretToken123456 key AIzaSyD1234567890abcdefghijk ' +
    'at https://antigravity.google/oauth-callback?%63ode=4%2F0AeanS0secretCode12345&%73tate=stateVal99 ' +
    'code 4/0AeanS0bareAuthCode12345'
  const shown = agyLoginFailure(leaky, { beforeLink: true })
  const summary = agyLoginLogSummary(leaky)

  for (const output of [shown, summary]) {
    expect(output).not.toContain('alice.smith+dev@example.com')
    expect(output).not.toContain('ya29.secretAccessToken123')
    expect(output).not.toContain('1//0gRefreshSecretToken123456')
    expect(output).not.toContain('AIzaSyD1234567890abcdefghijk')
    expect(output).not.toContain('0AeanS0secretCode12345')
    expect(output).not.toContain('stateVal99')
    expect(output).not.toContain('0AeanS0bareAuthCode12345')
    expect(output).toContain('[redacted]')
  }
  expect(shown).toContain('Unable to sign in as [redacted].')

  // IPv6 URLs with percent-encoded params, quoted/escaped OAuth codes, and numeric-domain emails
  // are redacted; filenames, paths, and semver specs stay intact.
  const ipv6Url = 'http://[::1]/oauth-callback?%63ode=secretCode12345&%73tate=stateVal99'
  expect(agyLoginLogSummary(`Failed: ${ipv6Url}`)).toBe('Failed: [redacted]')
  expect(agyLoginFailure(`Failed: ${ipv6Url}`, { beforeLink: true })).toBe(
    'Could not start Antigravity sign-in: Failed: [redacted]'
  )
  const quotedJsonCode = 'Failed: {"authorization_code":"my-secret-auth-code-123"}'
  expect(agyLoginLogSummary(quotedJsonCode)).toBe('Failed: {[redacted]}')
  expect(agyLoginFailure(quotedJsonCode, { beforeLink: true })).toBe(
    'Could not start Antigravity sign-in: Failed: {[redacted]}'
  )
  const escapedCode = 'Failed: auth_code: "prefix\\"remainingSecret123"'
  expect(agyLoginLogSummary(escapedCode)).toBe('Failed: [redacted]')
  expect(agyLoginFailure(escapedCode, { beforeLink: true })).toBe(
    'Could not start Antigravity sign-in: Failed: [redacted]'
  )
  expect(agyLoginLogSummary('Failed: auth_code: "prefix"remainingSecret123')).toBe(
    'Failed: [redacted]'
  )
  expect(agyLoginLogSummary("Failed: auth_code: 'part1'\\''part2'")).toBe('Failed: [redacted]')
  expect(agyLoginLogSummary('account alice@123.45.example.com blocked')).toBe(
    'account [redacted] blocked'
  )
  expect(agyLoginFailure(`${'AbCdEf0123456789'.repeat(7)}:`, { beforeLink: true })).toBe(
    SIGN_IN_FAILED
  )

  // File paths, filenames, and semver specs stay intact.
  const appImageError = 'exec failed: antigravity-cli-1.5.24-linux-x64-experimental.AppImage'
  expect(agyLoginFailure(appImageError, { beforeLink: true })).toBe(
    `Could not start Antigravity sign-in: ${appImageError}`
  )
  const longPathError = `exec: /tmp/${'a'.repeat(64)}/agy.log: permission denied`
  expect(agyLoginFailure(longPathError, { beforeLink: true })).toBe(
    `Could not start Antigravity sign-in: ${longPathError}`
  )
  const relativePathError = `missing node_modules/${'A'.repeat(40)}/agy.log`
  expect(agyLoginFailure(relativePathError, { beforeLink: true })).toBe(
    `Could not start Antigravity sign-in: ${relativePathError}`
  )
  const longSemverError = `install pkg@1.2.3-${'x'.repeat(64)}+build.42`
  expect(agyLoginFailure(longSemverError, { beforeLink: true })).toBe(
    `Could not start Antigravity sign-in: ${longSemverError}`
  )

  // Overflowed (>4 KB) tails fail closed so truncated credentials or incomplete PEMs never leak.
  const cutSingleLine = 'AbCdEf0123456789'.repeat(250)
  expect(agyLoginLogSummary(cutSingleLine, { truncated: true })).toBe('')
  expect(agyLoginFailure(cutSingleLine, { beforeLink: true, truncated: true })).toBe(SIGN_IN_FAILED)

  const incompletePem = 'MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7\nAgEAAoIBAQC7==\n'
  expect(agyLoginLogSummary(incompletePem, { truncated: true })).toBe('')
  expect(agyLoginFailure(incompletePem, { beforeLink: true, truncated: true })).toBe(SIGN_IN_FAILED)
})
