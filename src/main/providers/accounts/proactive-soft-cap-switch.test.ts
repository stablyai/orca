import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { indexAccountUsageObservations } from '#shared/agent-usage/rate-limits/account-usage-observations'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import {
  createManagedAuth,
  encodeJwtPart
} from '../../codex-accounts/runtime-home/runtime-home-service-test-harness'
import { CodexAccountService } from '../../codex-accounts/service'
import { CodexRuntimeHomeService } from '../../codex-accounts/runtime-home-service'
import { RateLimitService } from '../../rate-limits/service/rate-limit-service'
import { Store } from '../../persistence/loading-store/store'
import { closeTestStores, createSqliteTestStore } from '../../persistence/persistence-test-harness'
import { releaseIdleChatsOnOtherAccount } from '../../native-chat/agent-session-wire/host/structured-agent-session-account-switch'
import { createProactiveSoftCapSwitcher } from './proactive-soft-cap-switch'
import type { AccountSwitchSettings } from './automatic-account-switch'

const NOW = 1_800_000_000_000
const HOUR = 60 * 60_000

const cleanupDirs: string[] = []
afterEach(async () => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  await closeTestStores()
  while (cleanupDirs.length > 0) {
    const dir = cleanupDirs.pop()
    if (dir) {
      await rm(dir, { recursive: true, force: true })
    }
  }
})

function codexReading(
  accountId: string,
  sessionPercent: number,
  weeklyPercent = 10,
  updatedAt = NOW - 1_000
): ProviderRateLimits {
  return {
    provider: 'codex',
    updatedAt,
    status: 'ok',
    error: null,
    session: {
      usedPercent: sessionPercent,
      windowMinutes: 300,
      resetsAt: NOW + 2 * HOUR,
      resetDescription: null
    },
    weekly: {
      usedPercent: weeklyPercent,
      windowMinutes: 10_080,
      resetsAt: NOW + 24 * HOUR,
      resetDescription: null
    },
    usageMetadata: { readingAccount: { accountId, runtime: 'host', wslDistro: null } }
  }
}

async function seedCodexAccounts(ids: readonly string[]) {
  const root = await mkdtemp(join(tmpdir(), 'orca-soft-cap-proactive-'))
  cleanupDirs.push(root)
  const userDataDir = join(root, 'user-data')
  vi.stubEnv('HOME', root)
  vi.stubEnv('USERPROFILE', root)
  vi.stubEnv('ORCA_USER_DATA_PATH', userDataDir)
  installFakeAppEnvironment({
    getPath: (name) => (name === 'temp' ? tmpdir() : name === 'home' ? root : userDataDir)
  })
  const settings = getDefaultSettings(root)
  settings.automaticAccountSwitching = true
  settings.activeCodexManagedAccountId = ids[0] ?? null
  settings.activeCodexManagedAccountIdsByRuntime = { host: ids[0] ?? null, wsl: {} }
  settings.codexManagedAccounts = []
  for (const id of ids) {
    const idToken = `${encodeJwtPart({ alg: 'none' })}.${encodeJwtPart({
      email: `${id}@example.test`,
      'https://api.openai.com/auth': {
        chatgpt_account_id: `acct-${id}`,
        chatgpt_plan_type: 'plus'
      }
    })}.sig`
    const accessToken = `${encodeJwtPart({ alg: 'none' })}.${encodeJwtPart({
      exp: Math.floor((NOW + HOUR) / 1000)
    })}.sig`
    const home = createManagedAuth(
      userDataDir,
      id,
      JSON.stringify({
        tokens: {
          id_token: idToken,
          access_token: accessToken,
          refresh_token: `refresh-${id}`
        }
      })
    )
    settings.codexManagedAccounts.push({
      id,
      email: `${id}@example.test`,
      managedHomePath: home,
      managedHomeRuntime: 'host',
      wslDistro: null,
      providerAccountId: `acct-${id}`,
      workspaceLabel: null,
      workspaceAccountId: null,
      createdAt: NOW - HOUR,
      updatedAt: NOW - HOUR,
      lastAuthenticatedAt: NOW - HOUR
    })
  }
  settings.providerAccountOrder = { codex: [...ids] }
  return { root, settings }
}

describe('createProactiveSoftCapSwitcher', () => {
  it('switches proactively on soft cap without interrupting active streaming turns', async () => {
    const { settings } = await seedCodexAccounts(['a', 'b'])
    settings.softUsageCaps = { codex: { a: { sessionPercent: 30 } } }
    let currentSettings: AccountSwitchSettings = settings
    let streaming = true
    let usageRev = 1
    const selectedIds: string[] = []

    const switcher = createProactiveSoftCapSwitcher({
      settings: () => currentSettings,
      saveState: (patch) => {
        currentSettings = { ...currentSettings, ...patch }
      },
      rateLimits: () => ({
        cachedAccountUsage: () =>
          indexAccountUsageObservations(codexReading('a', 30), [
            { accountId: 'b', rateLimits: codexReading('b', 10) }
          ]),
        cachedUsageRevision: () => usageRev
      }),
      launchEnv: () => ({}),
      hostLaunchHome: async () => ({
        variable: 'CODEX_HOME',
        path: currentSettings.codexManagedAccounts?.[0]?.managedHomePath ?? ''
      }),
      canPrepare: () => true,
      hasActiveStreamingTurn: () => streaming,
      select: async (_provider, id, beforeCommit) => {
        beforeCommit(() => true)
        selectedIds.push(id)
        currentSettings = {
          ...currentSettings,
          activeCodexManagedAccountId: id,
          activeCodexManagedAccountIdsByRuntime: { host: id, wsl: {} }
        }
        return { activeAccountId: id }
      },
      now: () => NOW
    })

    // Mid-turn usage refresh must defer instead of interrupting the streaming turn.
    await expect(switcher.check('codex')).resolves.toEqual({ outcome: 'deferred-streaming' })
    expect(selectedIds).toEqual([])
    expect(currentSettings.activeCodexManagedAccountId).toBe('a')

    // Once the turn finishes, proactive switch moves cleanly to account b without setting a hard cooldown on a.
    streaming = false
    await expect(switcher.check('codex')).resolves.toMatchObject({
      outcome: 'switched',
      fromId: 'a',
      toId: 'b'
    })
    expect(selectedIds).toEqual(['b'])
    expect(currentSettings.activeCodexManagedAccountId).toBe('b')
    expect(currentSettings.accountCooldowns?.codex).toBeUndefined()
  })

  it('deduplicates all-soft-capped outcomes without thrashing and respects manual-pick floors', async () => {
    const { settings } = await seedCodexAccounts(['a', 'b'])
    settings.softUsageCaps = {
      codex: { a: { sessionPercent: 30 }, b: { weeklyPercent: 50 } }
    }
    let currentSettings: AccountSwitchSettings = settings
    let clock = NOW
    const cachedAccountUsage = vi.fn(() =>
      indexAccountUsageObservations(codexReading('a', 35), [
        { accountId: 'b', rateLimits: codexReading('b', 10, 50) }
      ])
    )
    const select = vi.fn(async () => ({ activeAccountId: 'b' }))

    const switcher = createProactiveSoftCapSwitcher({
      settings: () => currentSettings,
      saveState: (patch) => {
        currentSettings = { ...currentSettings, ...patch }
      },
      rateLimits: () => ({
        cachedAccountUsage,
        cachedUsageRevision: () => 1
      }),
      launchEnv: () => ({}),
      hostLaunchHome: async () => ({
        variable: 'CODEX_HOME',
        path: currentSettings.codexManagedAccounts?.[0]?.managedHomePath ?? ''
      }),
      canPrepare: () => true,
      hasActiveStreamingTurn: () => false,
      select,
      now: () => clock
    })

    await expect(switcher.check('codex')).resolves.toEqual({
      outcome: 'skipped',
      reason: 'all-soft-capped'
    })
    expect(select).not.toHaveBeenCalled()
    const callsAfterFirst = cachedAccountUsage.mock.calls.length

    // Immediate repeated check under unchanged state deduplicates without looping.
    clock += 5_000
    await expect(switcher.check('codex')).resolves.toEqual({
      outcome: 'skipped',
      reason: 'all-soft-capped'
    })
    expect(cachedAccountUsage.mock.calls.length).toBe(callsAfterFirst)

    // Manual pick newer than the reading does not immediately switch away.
    currentSettings = {
      ...currentSettings,
      softUsageCaps: { codex: { a: { sessionPercent: 30 } } },
      automaticAccountSwitchFloors: { codex: NOW }
    }
    await expect(switcher.check('codex')).resolves.toEqual({ outcome: 'before-floor' })
    expect(select).not.toHaveBeenCalled()
  })
})

describe('CodexAccountService.onSelectionApplied idle-chat release parity', () => {
  it('invokes selection listeners on select and releases idle Codex chats on the prior account', async () => {
    const { root, settings } = await seedCodexAccounts(['a', 'b'])
    const store = createSqliteTestStore(Store, { dataFile: join(root, 'state.json') })
    store.updateSettings({
      codexManagedAccounts: settings.codexManagedAccounts,
      activeCodexManagedAccountId: 'a',
      activeCodexManagedAccountIdsByRuntime: { host: 'a', wsl: {} }
    })
    const rateLimits = new RateLimitService()
    vi.spyOn(rateLimits, 'refreshForCodexAccountChange').mockResolvedValue(
      await rateLimits.getState()
    )
    const runtimeHome = new CodexRuntimeHomeService(store)
    vi.spyOn(runtimeHome, 'syncForCurrentSelection').mockImplementation(() => {})
    const codexAccounts = new CodexAccountService(store, rateLimits, runtimeHome)

    const releaseOffAccount = vi.fn(async () => {})
    const host = {
      loadedSessionIds: () => ['codex-chat-1', 'claude-chat-1'],
      startingSessionIds: () => [],
      releaseOffAccount,
      reads: {
        sessionAgent: (id: string) => (id.startsWith('codex') ? 'codex' : 'claude'),
        childAccountHome: (id: string) =>
          id === 'codex-chat-1'
            ? { variable: 'CODEX_HOME', path: join(root, 'a') }
            : { variable: 'CLAUDE_CONFIG_DIR', path: join(root, 'claude-a') },
        agentRunning: () => true
      }
    }

    const releasePromises: Promise<void>[] = []
    const unsubscribe = codexAccounts.onSelectionApplied((committed) => {
      expect(committed()).toBe(true)
      releasePromises.push(releaseIdleChatsOnOtherAccount(host, 'codex', committed))
    })

    await codexAccounts.selectAccount('b')
    await Promise.all(releasePromises)
    await Promise.all(
      runtimeHome
        .getManagedHostAccountHomesForSessionDiscovery()
        .map((home) => runtimeHome.prepareAccountHistory(home))
    )
    unsubscribe()

    expect(releaseOffAccount).toHaveBeenCalledTimes(1)
    expect(releaseOffAccount).toHaveBeenCalledWith('codex-chat-1', expect.any(Function))
  })
})
