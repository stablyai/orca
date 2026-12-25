import * as fs from 'node:fs/promises'
import { afterEach, describe, expect, it } from 'vitest'
import { parseAntigravityOAuthNetworkErrorFromLog } from './antigravity-oauth-network-error'

const tempDirs: string[] = []

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await fs.rm(dir, { recursive: true, force: true })
  }
})

describe('parseAntigravityOAuthNetworkErrorFromLog', () => {
  it('returns null for revoked tokens, signed-out logs, or network errors superseded by a new boot or auth verdict', () => {
    const revoked = [
      'I1214 13:59:35.616400      60 boot.go:65] Booting backend (overlay=false)',
      'W1214 13:59:35.788398     313 browser.go:407] token refresh failed: oauth2: "invalid_grant" "Bad Request"',
      'I1214 13:59:35.788432     313 keyring.go:73] keyringAuth: saved token invalid: oauth2: "invalid_grant" "Bad Request"',
      'I1214 13:59:35.788450      60 boot.go:103] Silent sign-in failed; session requests fail with auth_required until the client signs in.'
    ].join('\n')
    expect(parseAntigravityOAuthNetworkErrorFromLog(revoked)).toBeNull()

    const appendedNewBoot = [
      'I1214 13:00:00.000000       1 Starting ACP server (pid 10)',
      'W1214 13:00:01.000000      10 browser.go:405] token refresh failed due to network error: Post "https://oauth2.googleapis.com/token": EOF',
      'I1214 14:00:00.000000       1 Starting ACP server (pid 20)',
      'I1214 14:00:01.000000      20 boot.go:103] Silent sign-in failed; session requests fail with auth_required until the client signs in.'
    ].join('\n')
    expect(parseAntigravityOAuthNetworkErrorFromLog(appendedNewBoot)).toBeNull()

    const supersededByInvalid = [
      'I1214 14:00:00.000000      20 boot.go:65] Booting backend (overlay=false)',
      'W1214 14:00:01.000000      20 browser.go:405] token refresh failed due to network error: Post "https://oauth2.googleapis.com/token": EOF',
      'I1214 14:00:02.000000      20 keyring.go:73] keyringAuth: saved token invalid: oauth2: "invalid_grant"'
    ].join('\n')
    expect(parseAntigravityOAuthNetworkErrorFromLog(supersededByInvalid)).toBeNull()

    const supersededByRefresh = [
      'I1214 14:00:00.000000      20 boot.go:65] Booting backend (overlay=false)',
      'W1214 14:00:01.000000      20 browser.go:405] token refresh failed due to network error: Post "https://oauth2.googleapis.com/token": EOF',
      'I1214 14:00:05.000000      20 browser.go:420] token refreshed, new expiry=2026-12-14 15:00:00 +0000 UTC'
    ].join('\n')
    expect(parseAntigravityOAuthNetworkErrorFromLog(supersededByRefresh)).toBeNull()
  })

  it('redacts secrets, query URLs, and emails from the parsed network detail', () => {
    const log =
      'W1214 14:00:01.000000 20 browser.go:405] token refresh failed due to network error: Post "https://oauth2.googleapis.com/token": proxy https://proxy.example/auth?token=secret123 for alice@example.com failed with ya29.a0AfB_secret_token_value'
    expect(parseAntigravityOAuthNetworkErrorFromLog(log)).toEqual({
      detail: 'proxy [redacted] for [redacted] failed with [redacted]'
    })
  })
})
