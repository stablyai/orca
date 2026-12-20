import { mkdtempSync, mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import { createEmptyRateLimitState } from '../../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { getClaudeSystemDefaultAuthWarning } from '../../../shared/agent-accounts/claude/claude-system-default-auth-warning'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  AgentModelCatalogStore,
  agentModelCatalogStore
} from '../../native-chat/agent-model-catalog/agent-model-catalog-store'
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

    const after = await service.signInSystemDefault()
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
    await expect(service.signInSystemDefault()).rejects.toThrow(
      'Select System default before signing in to it.'
    )
    expect(runLogin).toHaveBeenCalledTimes(1)
  })

  it('scopes copy-link waits, supersedes queued attempts before start, and targets cancellation by request ID', async () => {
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
    const syncStarted = Promise.withResolvers<void>()
    const syncGate = Promise.withResolvers<void>()
    let blockNextSync = false
    const syncForCurrentSelection = vi.fn(async () => {
      if (blockNextSync) {
        blockNextSync = false
        syncStarted.resolve()
        await syncGate.promise
      }
    })
    const loginStarted = Promise.withResolvers<void>()
    const loginGate = Promise.withResolvers<void>()
    const runLogin = vi.fn(
      async (
        _args: string[],
        _cfg: ClaudeCommandConfig,
        _timeout: number,
        opts?: { signal?: AbortSignal }
      ) => {
        loginStarted.resolve()
        await new Promise<void>((resolve, reject) => {
          if (opts?.signal?.aborted) {
            reject(new Error('Claude sign-in was cancelled.'))
            return
          }
          opts?.signal?.addEventListener(
            'abort',
            () => reject(new Error('Claude sign-in was cancelled.')),
            { once: true }
          )
          void loginGate.promise.then(resolve)
        })
        return ''
      }
    )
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
        prepareAccountFolder: vi.fn(async () => ({ configDir: systemHome, readPath: systemHome })),
        removeAccountFolder: vi.fn(async () => {}),
        getRuntimeConfigDir: () => systemHome
      },
      runLogin
    )

    // Hold the mutation queue with a non-login action so a queued copy-link attempt cannot start yet.
    const blockerGate = Promise.withResolvers<void>()
    syncForCurrentSelection.mockImplementationOnce(async () => {
      await blockerGate.promise
    })
    const selectPending = service.selectAccount(null)

    const queuedSystem = service.signInSystemDefault(true, 'req-queued')
    expect(await service.waitForSignInLink()).toBeNull()
    expect(await service.waitForSignInLink('req-other')).toBeNull()
    expect(await service.waitForSignInLink('   ')).toBeNull()
    const queuedLinkWait = service.waitForSignInLink('req-queued')

    // Cancelling an unrelated request ID leaves the queued System default sign-in intact.
    expect(service.cancelPendingLogin('req-unrelated')).toBe(false)

    // Superseding with another request cancels the queued attempt before it ever runs login.
    const secondSystem = service.signInSystemDefault(false, 'req-second')
    expect(await queuedLinkWait).toBeNull()
    blockerGate.resolve()
    await selectPending
    await expect(queuedSystem).rejects.toThrow('Claude sign-in was cancelled.')

    // Only the second attempt reaches login; targeted cancel with another ID must not stop it.
    await loginStarted.promise
    expect(runLogin).toHaveBeenCalledTimes(1)
    expect(service.cancelPendingLogin('req-other')).toBe(false)
    expect(Reflect.apply(service.cancelPendingLogin, service, [null])).toBe(false)
    expect(await Reflect.apply(service.waitForSignInLink, service, [null])).toBeNull()

    // Missing or blank request ID on copyLink fails fast without cancelling the in-flight login.
    await expect(service.signInSystemDefault(true)).rejects.toThrow(
      'A sign-in link request ID is required when copying the link.'
    )
    await expect(service.signInSystemDefault(true, '   ')).rejects.toThrow(
      'A sign-in link request ID is required when copying the link.'
    )
    // Selecting a saved account also makes System default fail fast without cancelling in-flight login.
    settings = {
      ...settings,
      activeClaudeManagedAccountId: 'saved-1',
      activeClaudeManagedAccountIdsByRuntime: { host: 'saved-1', wsl: {} }
    }
    await expect(service.signInSystemDefault()).rejects.toThrow(
      'Select System default before signing in to it.'
    )
    settings = {
      ...settings,
      activeClaudeManagedAccountId: null,
      activeClaudeManagedAccountIdsByRuntime: { host: null, wsl: {} }
    }
    expect(runLogin).toHaveBeenCalledTimes(1)

    // Once CLI login finishes and post-login sync is awaiting, cancelPendingLogin returns false.
    blockNextSync = true
    loginGate.resolve()
    await syncStarted.promise
    expect(service.cancelPendingLogin('req-second')).toBe(false)
    syncGate.resolve()
    await secondSystem
  })

  it('ignores stale pre-sign-in System default notSignedIn probes without retiring Antigravity or managed probes', async () => {
    const store = new AgentModelCatalogStore()
    const staleStarted = Promise.withResolvers<void>()
    const staleGate = Promise.withResolvers<void>()
    const managedGate = Promise.withResolvers<void>()
    const staleSystemProbe = store.refresh('fp-claude-sys', 'claude', async () => {
      staleStarted.resolve()
      await staleGate.promise
      throw new AgentModelCatalogUnavailableError({ reason: 'notSignedIn', account: 'system' })
    })
    const managedProbe = store.refresh('fp-claude-managed', 'claude', async () => {
      await managedGate.promise
      return {
        models: [
          {
            id: 'claude-sonnet-4-6',
            label: 'Sonnet 4.6',
            isDefault: true,
            efforts: []
          }
        ],
        defaultModel: 'claude-sonnet-4-6',
        origin: 'probe'
      }
    })
    const agyProbe = store.refresh('fp-agy', 'antigravity', async () => {
      // Mid-probe auth observation clears notSignedIn before returning discovered models.
      store.clearAgentUnavailable('antigravity', 'notSignedIn')
      return {
        models: [
          {
            id: 'gemini-3-pro',
            label: 'Gemini 3 Pro',
            isDefault: true,
            efforts: []
          }
        ],
        defaultModel: 'gemini-3-pro',
        origin: 'probe'
      }
    })

    await staleStarted.promise
    store.clearAgentUnavailable('claude', 'notSignedIn', 'system')
    staleGate.resolve()
    managedGate.resolve()
    await staleSystemProbe
    const managedEntry = await managedProbe
    const agyEntry = await agyProbe

    expect(store.failures.latestNotSignedInAt('claude', 'system', false)).toBeNull()
    expect(managedEntry?.models.map((m) => m.id)).toEqual(['claude-sonnet-4-6'])
    expect(agyEntry?.models.map((m) => m.id)).toEqual(['gemini-3-pro'])

    // Provider-wide clear (account === undefined, used by Antigravity) never suppresses an in-flight probe's genuine notSignedIn.
    const agyFailGate = Promise.withResolvers<void>()
    const agyFailProbe = store.refresh('fp-agy-fail', 'antigravity', async () => {
      await agyFailGate.promise
      throw new AgentModelCatalogUnavailableError({ reason: 'notSignedIn' })
    })
    store.clearAgentUnavailable('antigravity', 'notSignedIn')
    agyFailGate.resolve()
    await agyFailProbe
    expect(store.failure('fp-agy-fail')?.unavailable).toEqual({ reason: 'notSignedIn' })

    // A cached entry whose last discovery reported System default unavailable becomes immediately due after clear.
    await store.refresh('fp-claude-cached-unavail', 'claude', async () => ({
      models: [
        {
          id: 'claude-sonnet-4-6',
          label: 'Sonnet 4.6',
          isDefault: true,
          efforts: []
        }
      ],
      defaultModel: 'claude-sonnet-4-6',
      origin: 'probe',
      unavailable: { reason: 'notSignedIn', account: 'system' }
    }))
    expect(store.get('fp-claude-cached-unavail')?.unavailable).toBe(true)
    store.clearAgentUnavailable('claude', 'notSignedIn', 'system')
    expect(store.probeDue('fp-claude-cached-unavail')).toBe(true)

    // A pre-sign-in probe that published progress before clear and ends with stale notSignedIn marks the entry due.
    const staleFinalGate = Promise.withResolvers<void>()
    const staleFinalStarted = Promise.withResolvers<void>()
    const staleFinalProbe = store.refresh(
      'fp-claude-stale-final',
      'claude',
      async (_selected, _owner, publish) => {
        publish?.(
          {
            models: [
              {
                id: 'claude-sonnet-4-6',
                label: 'Sonnet 4.6',
                isDefault: true,
                efforts: []
              }
            ],
            origin: 'probe'
          },
          false
        )
        staleFinalStarted.resolve()
        await staleFinalGate.promise
        throw new AgentModelCatalogUnavailableError({ reason: 'notSignedIn', account: 'system' })
      }
    )
    await staleFinalStarted.promise
    store.clearAgentUnavailable('claude', 'notSignedIn', 'system')
    staleFinalGate.resolve()
    await staleFinalProbe
    expect(store.probeDue('fp-claude-stale-final')).toBe(true)
    expect(store.failures.latestNotSignedInAt('claude', 'system', false)).toBeNull()

    // A queued listing admitted only after clear fences against post-clear clears, not earlier ones.
    const admissionGate = Promise.withResolvers<void>()
    const queuedProbe = store.refresh(
      'fp-claude-queued-post-clear',
      'claude',
      async () => {
        throw new AgentModelCatalogUnavailableError({ reason: 'notSignedIn', account: 'system' })
      },
      {
        admission: {
          acquire: async () => {
            await admissionGate.promise
            return () => {}
          }
        }
      }
    )
    store.clearAgentUnavailable('claude', 'notSignedIn', 'system')
    admissionGate.resolve()
    await queuedProbe
    expect(store.failure('fp-claude-queued-post-clear')?.unavailable).toEqual({
      reason: 'notSignedIn',
      account: 'system'
    })
  })

  it('still reports success and refreshes usage when post-login host pointer sync fails', async () => {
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
    const refreshForClaudeAccountChange = vi.fn(async () => createEmptyRateLimitState())
    const service = new ClaudeAccountService(
      { getSettings: () => settings, updateSettings: (p) => (settings = { ...settings, ...p }) },
      { evictInactiveClaudeCache: vi.fn(), refreshForClaudeAccountChange },
      {
        router,
        syncForCurrentSelection: vi.fn(async () => {
          throw new Error('EACCES writing pointer')
        }),
        publishAll: vi.fn(async () => {}),
        prepareAccountFolder: vi.fn(async () => ({ configDir: systemHome, readPath: systemHome })),
        removeAccountFolder: vi.fn(async () => {}),
        getRuntimeConfigDir: () => systemHome
      },
      vi.fn(async () => '')
    )

    await expect(service.signInSystemDefault()).resolves.toMatchObject({ activeAccountId: null })
    expect(refreshForClaudeAccountChange).toHaveBeenCalledTimes(1)
  })
})
