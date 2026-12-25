import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { getClaudeSystemDefaultAuthWarning } from '../../../shared/agent-accounts/claude/claude-system-default-auth-warning'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  readClaudeSystemDefaultSignInIssue,
  withClaudeSystemDefaultSignInStatus
} from './claude-system-default-sign-in'

const roots: string[] = []
afterEach(() => roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })))

function makeConfigDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'claude-system-default-sign-in-'))
  roots.push(dir)
  return dir
}

function writeCredentials(dir: string, payload: unknown, mtimeMs?: number): void {
  const file = join(dir, '.credentials.json')
  writeFileSync(file, JSON.stringify(payload), 'utf8')
  if (mtimeMs !== undefined) {
    const seconds = mtimeMs / 1000
    utimesSync(file, seconds, seconds)
  }
}

const baseDeps = {
  platform: 'win32' as const,
  now: () => 200_000,
  catalogNotSignedInAt: () => null,
  isNonSubscriptionAuth: async () => false,
  hasSecureStorageOverride: async () => false
}

function claudeReading(
  status: ProviderRateLimits['status'],
  failureKind?: NonNullable<ProviderRateLimits['usageMetadata']>['failureKind']
): ProviderRateLimits {
  return {
    provider: 'claude',
    session: null,
    weekly: null,
    updatedAt: 1,
    error: status === 'error' ? 'Sign in again to use this account.' : null,
    status,
    ...(failureKind ? { usageMetadata: { failureKind } } : {})
  }
}

describe('readClaudeSystemDefaultSignInIssue', () => {
  it('distinguishes an unused host from a missing Claude login', async () => {
    const dir = join(makeConfigDir(), '.claude')
    const deps = { ...baseDeps, platform: 'linux' as const }
    expect(await readClaudeSystemDefaultSignInIssue(dir, undefined, deps)).toBeUndefined()
    expect(await readClaudeSystemDefaultSignInIssue(dir, 'a@example.test', deps)).toBe('expired')
    mkdirSync(dir)
    expect(await readClaudeSystemDefaultSignInIssue(dir, undefined, deps)).toBe('missing')
  })

  it('retains a host login without saved accounts or usage readings', async () => {
    const dir = makeConfigDir()
    writeCredentials(dir, { claudeAiOauth: { accessToken: 'synthetic', expiresAt: 500_000 } })
    const state = await withClaudeSystemDefaultSignInStatus(
      { accounts: [], activeAccountId: null },
      {
        systemDefaultHome: () => dir,
        systemDefaultLoginAsync: async () => ({
          email: 'personal@example.test',
          organizationUuid: null,
          organizationName: null
        })
      },
      { ...baseDeps, platform: 'linux' }
    )
    expect(state).toEqual({
      accounts: [],
      activeAccountId: null,
      systemDefaultEmail: 'personal@example.test'
    })
  })

  it('never flags macOS Keychain users from absent or stale files, nor non-subscription or secure-storage setups', async () => {
    const dir = makeConfigDir()
    const darwinDeps = { ...baseDeps, platform: 'darwin' as const }
    expect(await readClaudeSystemDefaultSignInIssue(dir, 'a@example.test', darwinDeps)).toBe(
      undefined
    )

    writeCredentials(dir, {
      claudeAiOauth: {
        accessToken: 'old',
        expiresAt: 100_000,
        refreshToken: 'old-refresh',
        refreshTokenExpiresAt: 150_000
      }
    })
    expect(await readClaudeSystemDefaultSignInIssue(dir, 'a@example.test', darwinDeps)).toBe(
      undefined
    )
    expect(
      await readClaudeSystemDefaultSignInIssue(dir, 'a@example.test', {
        ...baseDeps,
        isNonSubscriptionAuth: async () => true
      })
    ).toBe(undefined)
    expect(
      await readClaudeSystemDefaultSignInIssue(dir, 'a@example.test', {
        ...baseDeps,
        hasSecureStorageOverride: async () => true
      })
    ).toBe(undefined)
  })

  it('flags missing or expired Windows/Linux credentials, spares renewable refresh tokens, and clears after file rewrite', async () => {
    const dir = makeConfigDir()
    expect(await readClaudeSystemDefaultSignInIssue(dir, 'a@example.test', baseDeps)).toBe(
      'expired'
    )
    expect(await readClaudeSystemDefaultSignInIssue(dir, undefined, baseDeps)).toBe('missing')

    // Expired access + expired refresh cannot renew.
    writeCredentials(dir, {
      claudeAiOauth: {
        accessToken: 'old',
        expiresAt: 100_000,
        refreshToken: 'old-refresh',
        refreshTokenExpiresAt: 150_000
      }
    })
    expect(await readClaudeSystemDefaultSignInIssue(dir, 'a@example.test', baseDeps)).toBe(
      'expired'
    )

    // Expired access with renewable refresh is spared unless CLI proved notSignedIn on this file revision.
    writeCredentials(
      dir,
      {
        claudeAiOauth: {
          accessToken: 'old',
          expiresAt: 100_000,
          refreshToken: 'legacy-refresh'
        }
      },
      120_000
    )
    expect(await readClaudeSystemDefaultSignInIssue(dir, 'a@example.test', baseDeps)).toBe(
      undefined
    )
    const withCatalogFailure = { ...baseDeps, catalogNotSignedInAt: () => 180_000 }
    expect(
      await readClaudeSystemDefaultSignInIssue(dir, 'a@example.test', withCatalogFailure)
    ).toBe('expired')

    // External `claude /login` rewrites .credentials.json past failedAt and clears the warning.
    writeCredentials(
      dir,
      {
        claudeAiOauth: {
          accessToken: 'fresh',
          expiresAt: 500_000,
          refreshToken: 'fresh-refresh'
        }
      },
      195_000
    )
    expect(
      await readClaudeSystemDefaultSignInIssue(dir, 'a@example.test', withCatalogFailure)
    ).toBe(undefined)
  })
})

describe('getClaudeSystemDefaultAuthWarning', () => {
  it('ignores unavailable WSL readings, keeps fresh host issues over stale ok readings, and honors error readings', () => {
    expect(
      getClaudeSystemDefaultAuthWarning({
        runtime: 'wsl',
        systemDefaultNeedsSignIn: 'expired',
        reading: claudeReading('unavailable', 'missing-credentials')
      })
    ).toBe(null)
    expect(
      getClaudeSystemDefaultAuthWarning({
        runtime: 'wsl',
        reading: claudeReading('error', 'missing-credentials')
      })
    ).toBe('expired')
    expect(
      getClaudeSystemDefaultAuthWarning({
        runtime: 'host',
        systemDefaultNeedsSignIn: 'missing',
        reading: claudeReading('ok')
      })
    ).toBe('missing')
    expect(
      getClaudeSystemDefaultAuthWarning({
        runtime: 'host',
        reading: claudeReading('ok')
      })
    ).toBe(null)
  })
})
