import { expect, it } from 'vitest'
import {
  ANTIGRAVITY_ACCOUNT_INELIGIBLE,
  ANTIGRAVITY_SUBSCRIPTION_REQUIRED,
  ANTIGRAVITY_VERIFICATION_REQUIRED_SIGN_IN
} from '../../shared/agent-accounts/antigravity/antigravity-sign-in-sentences'
import {
  agyLoginFailure,
  agyLoginFailureInfo,
  agyLoginLogSummary,
  SIGN_IN_FAILED
} from './antigravity-sign-in-failure'

const MISE_SHIM_ERROR =
  'mise ERROR No version is set for shim: agy. Run `mise use -g antigravity-cli@1.5.24` to set a default,\n' +
  'or `mise x antigravity-cli@1.5.24 -- agy` to run it once.\n'

it('surfaces a concise shim error before a sign-in link while keeping semver specs intact', () => {
  expect(agyLoginFailure(MISE_SHIM_ERROR, { beforeLink: true })).toBe(
    'Could not start Antigravity sign-in: mise ERROR No version is set for shim: agy. Run `mise use -g antigravity-cli@1.5.24` to set a default, or `mise x antigravity-cli@1.5.24 -- agy` to run it once.'
  )
  expect(
    agyLoginFailure('\u001b[31mmise\u001b[0m ERROR No version is set for shim: agy\n', {
      beforeLink: true
    })
  ).toBe('Could not start Antigravity sign-in: mise ERROR No version is set for shim: agy')
  expect(agyLoginLogSummary(MISE_SHIM_ERROR)).toBe(
    'mise ERROR No version is set for shim: agy. Run `mise use -g antigravity-cli@1.5.24` to set a default, or `mise x antigravity-cli@1.5.24 -- agy` to run it once.'
  )
})

it('falls back to the generic sign-in error on empty, unsafe, or post-link output', () => {
  expect(agyLoginFailure('', { beforeLink: true })).toBe(SIGN_IN_FAILED)
  expect(agyLoginFailure('  \u001b[31m\n\t\u001b[0m ', { beforeLink: true })).toBe(SIGN_IN_FAILED)
  expect(agyLoginFailure('{"error":"internal"}', { beforeLink: true })).toBe(SIGN_IN_FAILED)
  expect(agyLoginFailure('    at Object.<anonymous> (index.js:1:1)\n', { beforeLink: true })).toBe(
    SIGN_IN_FAILED
  )
  expect(agyLoginFailure('A'.repeat(80), { beforeLink: true })).toBe(SIGN_IN_FAILED)
  expect(
    agyLoginFailure('https://antigravity.google/oauth-callback?code=4/0AeanS0secretCode123456', {
      beforeLink: true
    })
  ).toBe(SIGN_IN_FAILED)
  expect(agyLoginFailure(MISE_SHIM_ERROR)).toBe(SIGN_IN_FAILED)
  expect(agyLoginFailure(MISE_SHIM_ERROR, { beforeLink: false })).toBe(SIGN_IN_FAILED)
})

it('bounds long pre-link errors and log tails', () => {
  const longOutput = `mise ERROR ${'detail '.repeat(80)}end-marker`
  const shown = agyLoginFailure(longOutput, { beforeLink: true })
  expect(shown.startsWith('Could not start Antigravity sign-in: mise ERROR ')).toBe(true)
  expect(shown.endsWith('…')).toBe(true)
  expect(shown.length).toBeLessThanOrEqual('Could not start Antigravity sign-in: '.length + 200)

  const summary = agyLoginLogSummary(longOutput)
  expect(summary.startsWith('…')).toBe(true)
  expect(summary.endsWith('end-marker')).toBe(true)
  expect(summary.length).toBeLessThanOrEqual(300)
  expect(summary).not.toContain('\n')
})

it('drops an emoji split by the detail cap instead of leaving a lone surrogate', () => {
  const detail = `${'a'.repeat(197)} 🎉${'b'.repeat(40)}`
  const shown = agyLoginFailure(detail, { beforeLink: true })
  expect(shown).toBe(`Could not start Antigravity sign-in: ${'a'.repeat(197)}…`)
})

it('drops an emoji split by the log summary cap instead of leaving a lone surrogate', () => {
  expect(agyLoginLogSummary(`x🎉${'b'.repeat(298)}`)).toBe(`…${'b'.repeat(298)}`)
})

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

it('keeps existing recognised sign-in failures unchanged', () => {
  for (const options of [
    undefined,
    { beforeLink: true },
    { beforeLink: false },
    { beforeLink: true, truncated: true }
  ]) {
    expect(agyLoginFailure('error: SUBSCRIPTION_REQUIRED', options)).toBe(
      ANTIGRAVITY_SUBSCRIPTION_REQUIRED
    )
    expect(agyLoginFailure('onboarding failed for account', options)).toBe(
      ANTIGRAVITY_ACCOUNT_INELIGIBLE
    )
    expect(agyLoginFailure('account is ineligible', options)).toBe(ANTIGRAVITY_ACCOUNT_INELIGIBLE)
    expect(agyLoginFailure('oauth2: "invalid_grant" "Malformed auth code."', options)).toBe(
      "Google didn't accept that code. Sign in again to get a new one."
    )
    expect(agyLoginFailure('oauth2: access_denied', options)).toBe(
      'Google sign-in for Antigravity was not approved. Start sign-in again.'
    )
    expect(agyLoginFailure('user cancelled login', options)).toBe(
      'Google sign-in for Antigravity was not approved. Start sign-in again.'
    )
  }
  const nearHeadTail = `${'x'.repeat(1000)} SUBSCRIPTION_REQUIRED\n${'z'.repeat(3450)}\n`.slice(
    -4_000
  )
  expect(agyLoginFailure(nearHeadTail, { beforeLink: true, truncated: true })).toBe(
    ANTIGRAVITY_SUBSCRIPTION_REQUIRED
  )
})

it('surfaces the redacted reason agy gives for a failed sign-in after the link', () => {
  const link =
    'https://accounts.google.com/o/oauth2/auth?response_type=code&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&state=stateVal99'
  // agy 1.5.x output when the host cannot resolve Google's token endpoint.
  const dnsFailure = [
    'Open this link in a browser to log in with Google:',
    link,
    'E1209 17:53:47.122694      70 browser.go:131] consumerOAuth: token exchange failed due to network error: Post "https://oauth2.googleapis.com/token": dial tcp: lookup oauth2.googleapis.com on [fd7a:115c:a1e0::53]:53: server misbehaving',
    'Error: couldn\'t log in: token exchange failed: Post "https://oauth2.googleapis.com/token": dial tcp: lookup oauth2.googleapis.com on [fd7a:115c:a1e0::53]:53: server misbehaving',
    ''
  ].join('\n')
  const shown = agyLoginFailure(dnsFailure, { beforeLink: false })
  expect(shown).toBe(
    'Google sign-in for Antigravity failed: token exchange failed: dial tcp: lookup oauth2.googleapis.com on [fd7a:115c:a1e0::53]:53: server misbehaving. Start sign-in again.'
  )
  const summary = agyLoginLogSummary(dnsFailure)
  for (const output of [shown, summary]) {
    expect(output).not.toContain('stateVal99')
  }
  expect(summary).toContain('server misbehaving')

  const leaky = `${link}\nError: couldn't log in: rejected alice@example.com code 4/0AeanS0secretCode12345 at https://antigravity.google/oauth-callback?code=x&state=stateVal99\n`
  expect(agyLoginFailure(leaky, { beforeLink: false })).toBe(
    'Google sign-in for Antigravity failed: rejected [redacted] code [redacted] at [redacted]. Start sign-in again.'
  )
  expect(agyLoginFailure(`${link}\nError: couldn't log in:\n`, { beforeLink: false })).toBe(
    SIGN_IN_FAILED
  )
  expect(agyLoginFailure(dnsFailure, { beforeLink: false, truncated: true })).toBe(SIGN_IN_FAILED)
  expect(agyLoginFailure(`${link}\n${MISE_SHIM_ERROR}`, { beforeLink: false })).toBe(SIGN_IN_FAILED)
  // An `Error:` printed before the link is not why the later step failed.
  const staleError = `Error: could not open a browser: no display\n${link}\npanic: runtime error\n`
  expect(agyLoginFailure(staleError, { beforeLink: false })).toBe(SIGN_IN_FAILED)

  // A detail ending in a period does not produce a double period before `Start sign-in again.`
  const locationFailure = `${link}\nError: couldn't log in: Your current account is not eligible for Antigravity, because it is not currently available in your location.\n`
  expect(agyLoginFailure(locationFailure, { beforeLink: false })).toBe(
    'Google sign-in for Antigravity failed: Your current account is not eligible for Antigravity, because it is not currently available in your location. Start sign-in again.'
  )

  // HTTP 407 proxy auth errors take precedence over raw transport details.
  const proxyAuthFailure = `${link}\nError: couldn't log in: token exchange failed: Post "https://oauth2.googleapis.com/token": proxyconnect tcp: HTTP 407 Proxy Authentication Required\n`
  expect(agyLoginFailure(proxyAuthFailure, { beforeLink: false })).toBe(
    'Google sign-in for Antigravity failed: the network proxy requires authentication (HTTP 407). Configure proxy credentials under Settings → Advanced → Network.'
  )

  // proxyFallbackReason replaces post-link network errors, never account/eligibility or pre-link errors.
  const proxyReason = 'unsupported proxy fallback'
  expect(agyLoginFailure(dnsFailure, { beforeLink: false, proxyFallbackReason: proxyReason })).toBe(
    proxyReason
  )
  expect(
    agyLoginFailure(locationFailure, { beforeLink: false, proxyFallbackReason: proxyReason })
  ).toBe(
    'Google sign-in for Antigravity failed: Your current account is not eligible for Antigravity, because it is not currently available in your location. Start sign-in again.'
  )
  expect(
    agyLoginFailure(MISE_SHIM_ERROR, { beforeLink: true, proxyFallbackReason: proxyReason })
  ).not.toBe(proxyReason)
  expect(
    agyLoginFailure(`${link}\npanic: runtime error\n`, {
      beforeLink: false,
      proxyFallbackReason: proxyReason
    })
  ).toBe(SIGN_IN_FAILED)
})

it('extracts Google account verification challenge URLs while keeping logs redacted', () => {
  const link =
    'https://accounts.google.com/o/oauth2/auth?response_type=code&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&state=stateVal99'
  const verifyUrl =
    'https://accounts.google.com/v3/signin/continue?plt=AKgnsbSecretToken123&continue=https://developers.google.com/gemini-code-assist/auth/auth_success_gemini&sarp=1&scc=1&flowName=GlifWebSignIn&authuser'
  const withUrl = [
    'Open this link in a browser to log in with Google:',
    link,
    'Error: Account verification is required for your personal Antigravity plan. Verify your account to continue.',
    'Verify:',
    verifyUrl,
    'Verification links expire after a few minutes. Try again after verifying or to get a fresh link.'
  ].join('\n')

  expect(agyLoginFailureInfo(withUrl, { beforeLink: false })).toEqual({
    error: ANTIGRAVITY_VERIFICATION_REQUIRED_SIGN_IN,
    verificationRequired: true,
    verificationUrl: verifyUrl
  })
  // Host logs must never contain the short-lived plt verification token.
  expect(agyLoginLogSummary(withUrl)).not.toContain('AKgnsbSecretToken123')

  // Older agy CLIs report verification required without printing a link.
  const withoutUrl = [
    link,
    "Error: couldn't log in: Account verification is required for your personal Antigravity plan. Verify your account to continue.Alternatively, select another available plan, or try signing in with a different personal Google account."
  ].join('\n')
  expect(agyLoginFailureInfo(withoutUrl, { beforeLink: false })).toEqual({
    error: ANTIGRAVITY_VERIFICATION_REQUIRED_SIGN_IN,
    verificationRequired: true
  })

  // Fail closed on truncated output: keep verificationRequired, drop the potentially cut URL.
  expect(agyLoginFailureInfo(withUrl, { beforeLink: false, truncated: true })).toEqual({
    error: ANTIGRAVITY_VERIFICATION_REQUIRED_SIGN_IN,
    verificationRequired: true
  })
})
