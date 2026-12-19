import { mkdtempSync, mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import { createEmptyRateLimitState } from '../../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { getClaudeSystemDefaultAuthWarning } from '../../../shared/agent-accounts/claude/claude-system-default-auth-warning'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { agentModelCatalogStore } from '../../native-chat/agent-model-catalog/agent-model-catalog-store'
import { AgentModelCatalogUnavailableError } from '../../native-chat/agent-model-catalog/agent-model-catalog-unavailable'
import { ClaudeProfileRouter } from '../profiles/routing/claude-profile-router'
import { ClaudeAccountService } from '../service'
import type { ClaudeCommandConfig } from '../sign-in/claude-command-process'
import { readClaudeSystemDefaultSignInIssue } from './claude-system-default-sign-in'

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

describe('ClaudeAccountService.signInSystemDefault', () => {
  it('signs in System default without adding a saved account and clears notSignedIn state', async () => {
    const root = makeConfigDir()
    const systemHome = join(root, '.claude')
    mkdirSync(systemHome, { recursive: true })
    writeCredentials(systemHome, {
      claudeAiOauth: { accessToken: '', refreshToken: '', expiresAt: 0 }
    })
    writeFileSync(
      join(systemHome, '.claude.json'),
      JSON.stringify({
        oauthAccount: { emailAddress: 'old@example.test', organizationUuid: 'org-1' }
      })
    )
    let settings: GlobalSettings = {
      ...getDefaultSettings('/tmp'),
      activeClaudeManagedAccountId: null,
      claudeManagedAccounts: [
        {
          id: 'saved-1',
          email: 'saved@example.test',
          managedAuthPath: join(root, 'claude-profiles', 'saved-1', 'home'),
          managedAuthRuntime: 'host',
          wslDistro: null,
          authMethod: 'subscription-oauth',
          createdAt: 1,
          updatedAt: 1,
          lastAuthenticatedAt: 1
        }
      ]
    }
    const router = new ClaudeProfileRouter({
      getSettings: () => settings,
      dataRoot: root,
      userHome: root,
      env: { CLAUDE_CONFIG_DIR: systemHome }
    })
    const refreshForClaudeAccountChange = vi.fn(async () => createEmptyRateLimitState())
    const evictInactiveClaudeCache = vi.fn()
    const runLogin = vi.fn(async (_args: string[], cfg: ClaudeCommandConfig) => {
      expect(cfg.windowsPath).toBe(systemHome)
      expect(cfg.envConfigDir).toBe(systemHome)
      writeCredentials(systemHome, {
        claudeAiOauth: {
          accessToken: 'fresh-access',
          refreshToken: 'fresh-refresh',
          expiresAt: 4_102_444_800_000
        }
      })
      writeFileSync(
        join(systemHome, '.claude.json'),
        JSON.stringify({
          oauthAccount: { emailAddress: 'fresh@example.test', organizationUuid: 'org-2' }
        })
      )
      return ''
    })
    const service = new ClaudeAccountService(
      { getSettings: () => settings, updateSettings: (p) => (settings = { ...settings, ...p }) },
      { evictInactiveClaudeCache, refreshForClaudeAccountChange },
      {
        router,
        syncForCurrentSelection: vi.fn(async () => {}),
        publishAll: vi.fn(async () => {}),
        prepareAccountFolder: vi.fn(async () => {
          throw new Error('must not prepare a managed profile folder')
        }),
        removeAccountFolder: vi.fn(async () => {}),
        getRuntimeConfigDir: () => systemHome
      },
      runLogin
    )

    agentModelCatalogStore.failures.probeFailed(
      'system-default-sign-in-test',
      'claude',
      new AgentModelCatalogUnavailableError({ reason: 'notSignedIn', account: 'system' })
    )
    agentModelCatalogStore.failures.probeFailed(
      'managed-account-sign-in-test',
      'claude',
      new AgentModelCatalogUnavailableError({ reason: 'notSignedIn', account: 'managed' })
    )
    const before = await service.listAccountsAsync()
    expect(before.systemDefaultNeedsSignIn).toBe('expired')
    expect(before.systemDefaultEmail).toBe('old@example.test')

    const after = await service.signInSystemDefault({ runtime: 'host' })
    expect(after.accounts.map((account) => account.id)).toEqual(['saved-1'])
    expect(after.activeAccountId).toBeNull()
    expect(after.systemDefaultNeedsSignIn).toBeUndefined()
    expect(after.systemDefaultEmail).toBe('fresh@example.test')
    expect(
      agentModelCatalogStore.failures.latestNotSignedInAt('claude', 'system', false)
    ).toBeNull()
    expect(
      agentModelCatalogStore.failures.latestNotSignedInAt('claude', 'managed', false)
    ).not.toBeNull()
    agentModelCatalogStore.clearAgentUnavailable('claude', 'notSignedIn', 'managed')
    expect(refreshForClaudeAccountChange).toHaveBeenCalledTimes(1)

    settings = {
      ...settings,
      activeClaudeManagedAccountId: 'saved-1',
      activeClaudeManagedAccountIdsByRuntime: { host: 'saved-1', wsl: {} }
    }
    await expect(service.signInSystemDefault({ runtime: 'host' })).rejects.toThrow(
      'Select System default before signing in to it.'
    )
    expect(runLogin).toHaveBeenCalledTimes(1)
  })

  it('preserves host notSignedIn state after WSL sign-in and scopes copy-link waits by request ID', async () => {
    const root = makeConfigDir()
    const systemHome = join(root, '.claude')
    mkdirSync(systemHome, { recursive: true })
    let settings: GlobalSettings = {
      ...getDefaultSettings('/tmp'),
      activeClaudeManagedAccountId: null
    }
    const router = new ClaudeProfileRouter({
      getSettings: () => settings,
      dataRoot: root,
      userHome: root,
      env: { CLAUDE_CONFIG_DIR: systemHome }
    })
    const syncForCurrentSelection = vi.fn(async () => {})
    const loginGate = Promise.withResolvers<void>()
    const service = new ClaudeAccountService(
      { getSettings: () => settings, updateSettings: (p) => (settings = { ...settings, ...p }) },
      {
        evictInactiveClaudeCache: vi.fn(),
        refreshForClaudeAccountChange: vi.fn(async () => createEmptyRateLimitState())
      },
      {
        router,
        syncForCurrentSelection,
        publishAll: vi.fn(async () => {}),
        prepareAccountFolder: vi.fn(async () => {
          throw new Error('must not prepare a managed profile folder')
        }),
        prepareSystemDefaultSignIn: vi.fn(async () => ({
          windowsPath: systemHome,
          linuxPath: '/home/dev/.claude',
          wslDistro: 'Ubuntu',
          envConfigDir: null
        })),
        removeAccountFolder: vi.fn(async () => {}),
        getRuntimeConfigDir: () => systemHome
      },
      vi.fn(async () => {
        await loginGate.promise
        return ''
      })
    )

    agentModelCatalogStore.failures.probeFailed(
      'host-system-preserved-on-wsl-test',
      'claude',
      new AgentModelCatalogUnavailableError({ reason: 'notSignedIn', account: 'system' })
    )
    const pending = service.signInSystemDefault(
      { runtime: 'wsl', wslDistro: 'Ubuntu' },
      true,
      'req-1'
    )
    expect(await service.waitForSignInLink()).toBeNull()
    expect(await service.waitForSignInLink('req-other')).toBeNull()
    loginGate.resolve()
    await pending

    expect(syncForCurrentSelection).toHaveBeenCalledWith(
      { runtime: 'wsl', wslDistro: 'Ubuntu' },
      { throwOnWslError: true }
    )
    expect(
      agentModelCatalogStore.failures.latestNotSignedInAt('claude', 'system', false)
    ).not.toBeNull()
    agentModelCatalogStore.clearAgentUnavailable('claude', 'notSignedIn', 'system')
  })
})
