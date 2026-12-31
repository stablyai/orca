import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { indexAccountUsageObservations } from '#shared/agent-usage/rate-limits/account-usage-observations'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { createVaultMutationLock } from '../../antigravity/accounts/native-account-rename'
import { AGY_HOST_SELECTION } from '../../antigravity/accounts/agy-account-selection'
import type {
  AntigravityAccountVault,
  StoredAntigravityAccount
} from '../../antigravity/accounts/native-account-store'
import type { AntigravityNativeCredential } from '../../antigravity/credentials/native-credential-codec'
import {
  AntigravitySelectionSuperseded,
  type AntigravitySelectionGuard
} from '../../antigravity/credentials/native-account-selection-commit'
import { isCodexHostAccountBlocked } from '../../codex/history/resume/codex-resume-account-eligibility'
import { Store } from '../../persistence/loading-store/store'
import { closeTestStores, createSqliteTestStore } from '../../persistence/persistence-test-harness'
import type { AccountSwitchSettings } from './automatic-account-switch'
import { manualSoftCapOverrides } from './manual-soft-cap-override'
import { createProactiveAntigravitySoftCapSwitcher } from './proactive-antigravity-soft-cap-switch'
import { installProviderAccountSoftCapHooks } from './provider-soft-cap-hooks'

vi.mock('electron', () => ({
  app: { getPath: () => tmpdir(), getVersion: () => '0.0.0-test', isPackaged: false },
  safeStorage: { isEncryptionAvailable: () => false }
}))

const NOW = 1_800_000_000_000
const HOUR = 60 * 60_000

let directory: string

beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue(NOW)
  directory = mkdtempSync(join(tmpdir(), 'orca-manual-soft-cap-override-'))
  manualSoftCapOverrides.reset()
  AGY_HOST_SELECTION.note({ selectedAccountId: null, accounts: [] })
})

afterEach(async () => {
  manualSoftCapOverrides.reset()
  AGY_HOST_SELECTION.note({ selectedAccountId: null, accounts: [] })
  vi.restoreAllMocks()
  await closeTestStores()
  rmSync(directory, { recursive: true, force: true })
})

function codexReading(
  accountId: string,
  sessionPercent: number,
  weeklyPercent: number,
  updatedAt: number,
  sessionResetsAt = NOW + 2 * HOUR
): ProviderRateLimits {
  return {
    provider: 'codex',
    updatedAt,
    status: 'ok',
    error: null,
    session: {
      usedPercent: sessionPercent,
      windowMinutes: 300,
      resetsAt: sessionResetsAt,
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

function agyReading(
  sessionPercent: number,
  weeklyPercent: number,
  updatedAt: number,
  sessionResetsAt = NOW + 2 * HOUR
): ProviderRateLimits {
  return {
    provider: 'antigravity',
    updatedAt,
    status: 'ok',
    error: null,
    session: null,
    weekly: null,
    buckets: [
      {
        id: 'gemini-5h',
        name: 'Gemini 5h',
        group: 'Gemini',
        usedPercent: sessionPercent,
        windowMinutes: 300,
        resetsAt: sessionResetsAt,
        resetDescription: null
      },
      {
        id: '3p-weekly',
        name: '3P weekly',
        group: 'Claude',
        usedPercent: weeklyPercent,
        windowMinutes: 10_080,
        resetsAt: NOW + 24 * HOUR,
        resetDescription: null
      }
    ]
  }
}

function makeAgyAccount(
  id: string,
  reading: ProviderRateLimits
): { account: StoredAntigravityAccount; parsed: AntigravityNativeCredential } {
  const credentials = JSON.stringify({ id })
  const email = `${id}@example.test`
  const subject = `sub-${id}`
  return {
    parsed: {
      contents: credentials,
      authMethod: 'consumer',
      identity: { issuer: 'https://accounts.google.com', subject, email },
      accessToken: `access-${id}`,
      refreshToken: `refresh-${id}`,
      accessTokenExpiresAt: NOW + HOUR,
      unified: false
    },
    account: {
      id,
      email,
      subject,
      authMethod: 'consumer',
      credentials,
      createdAt: NOW - HOUR,
      updatedAt: NOW - HOUR,
      usage: [
        { target: { runtime: 'host', wslDistro: null }, rateLimits: reading, source: 'active' }
      ]
    }
  }
}

function seedCodexAccountInStore(store: Store, id: string): void {
  const home = join(directory, `codex-${id}`)
  store.updateSettings(
    {
      codexManagedAccounts: [
        ...(store.getSettings().codexManagedAccounts ?? []),
        {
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
        }
      ]
    },
    { notifyListeners: false }
  )
}

function wireHooks(
  store: Store,
  state: {
    codexReading: ProviderRateLimits | null
    agyReading: ProviderRateLimits | null
  }
): void {
  const rateLimits = {
    onUsageRevision: () => () => {},
    cachedAccountUsage: () =>
      state.codexReading
        ? indexAccountUsageObservations(state.codexReading, [])
        : indexAccountUsageObservations(null, []),
    cachedAntigravityAccounts: () =>
      state.agyReading
        ? [
            {
              accountId: 'agy-a',
              email: 'agy-a@example.test',
              active: true,
              selected: true,
              rateLimits: state.agyReading
            }
          ]
        : [],
    cachedUsageRevision: () => 1
  }
  const codexAccounts = {
    onSelectionApplied: () => () => {},
    accountMutationIdle: () => true,
    selectHostAccountIfIdle: async () => undefined
  }
  const claudeAccounts = {
    accountMutationIdle: () => true,
    selectHostAccountIfIdle: async () => undefined
  }
  const codexRuntimeHome = {
    resolveSelectedHostAccountCodexHomePathForResumeAsync: async () => null
  }
  const claudeRuntimeAuth = {
    router: {
      userHome: directory,
      accountHome: (id: string) => join(directory, 'claude', id),
      systemDefaultHome: () => join(directory, '.claude'),
      systemDefaultLoginAsync: async () => null
    }
  }
  // Pass minimal test doubles matching only the methods installProviderAccountSoftCapHooks reads.
  installProviderAccountSoftCapHooks({
    store,
    rateLimits: Object.assign(Object.create(null), rateLimits),
    codexAccounts: Object.assign(Object.create(null), codexAccounts),
    codexRuntimeHome: Object.assign(Object.create(null), codexRuntimeHome),
    claudeAccounts: Object.assign(Object.create(null), claudeAccounts),
    claudeRuntimeAuth: Object.assign(Object.create(null), claudeRuntimeAuth)
  })
}

describe('manual soft-cap override observer, cap-clear invalidation, and restart persistence', () => {
  it('captures manual picks after enabling automatic switching when startup began disabled', () => {
    const store = createSqliteTestStore(Store, { dataFile: join(directory, 'state-disabled.json') })
    seedCodexAccountInStore(store, 'a')
    store.updateSettings(
      {
        automaticAccountSwitching: false,
        activeCodexManagedAccountId: 'a',
        activeCodexManagedAccountIdsByRuntime: {
          host: 'a',
          wsl: {},
          hostPick: { id: 'a', by: 'person' }
        },
        softUsageCaps: { codex: { a: { sessionPercent: 30, weeklyPercent: 50 } } }
      },
      { notifyListeners: false }
    )
    const state: {
      codexReading: ProviderRateLimits | null
      agyReading: ProviderRateLimits | null
    } = {
      codexReading: codexReading('a', 40, 10, NOW - 1_000),
      agyReading: null
    }
    wireHooks(store, state)

    // Enable automatic switching after startup, then manually pick capped account A.
    store.updateSettings({ automaticAccountSwitching: true }, { notifyListeners: true })
    store.updateSettings(
      { automaticAccountSwitchFloors: { codex: NOW } },
      { notifyListeners: true }
    )

    // Forced post-pick usage refresh arrives with updatedAt > floor, still at 40% session.
    const refreshed = codexReading('a', 40, 10, NOW + 1_500)
    const resolution = manualSoftCapOverrides.resolve({
      provider: 'codex',
      accountId: 'a',
      floor: NOW,
      isManualPick: true,
      cap: { sessionPercent: 30, weeklyPercent: 50 },
      reading: refreshed,
      now: NOW + 2_000,
      demand: { provider: 'codex', scope: 'all' }
    })
    expect(resolution.beforeFloor).toBe(false)
    expect(resolution.suppressedSoftCapWindows?.has('session')).toBe(true)
    expect(resolution.suppressedSoftCapWindows?.has('weekly')).toBe(false)
  })

  it('invalidates suppression when the configured cap is cleared while preserving it when resolve omits cap', () => {
    const store = createSqliteTestStore(Store, { dataFile: join(directory, 'state-clear.json') })
    seedCodexAccountInStore(store, 'a')
    store.updateSettings(
      {
        automaticAccountSwitching: true,
        activeCodexManagedAccountId: 'a',
        activeCodexManagedAccountIdsByRuntime: {
          host: 'a',
          wsl: {},
          hostPick: { id: 'a', by: 'person' }
        },
        softUsageCaps: { codex: { a: { sessionPercent: 30 } } }
      },
      { notifyListeners: false }
    )
    const state: {
      codexReading: ProviderRateLimits | null
      agyReading: ProviderRateLimits | null
    } = {
      codexReading: codexReading('a', 40, 10, NOW - 1_000),
      agyReading: null
    }
    wireHooks(store, state)
    store.updateSettings(
      { automaticAccountSwitchFloors: { codex: NOW } },
      { notifyListeners: true }
    )

    const refreshed = codexReading('a', 40, 10, NOW + 1_500)

    // Calling resolve without a cap (Codex hard-refusal gate) must NOT discard active suppression.
    expect(
      manualSoftCapOverrides.resolve({
        provider: 'codex',
        accountId: 'a',
        floor: NOW,
        isManualPick: true,
        cap: undefined,
        reading: refreshed,
        now: NOW + 2_000,
        demand: { provider: 'codex', scope: 'all' }
      })
    ).toEqual({ beforeFloor: false })
    expect(
      manualSoftCapOverrides
        .resolve({
          provider: 'codex',
          accountId: 'a',
          floor: NOW,
          isManualPick: true,
          cap: { sessionPercent: 30 },
          reading: refreshed,
          now: NOW + 2_000,
          demand: { provider: 'codex', scope: 'all' }
        })
        .suppressedSoftCapWindows?.has('session')
    ).toBe(true)

    // Clearing the configured cap invalidates the suppression record so restoring 30% enforces immediately.
    store.updateSettings({ softUsageCaps: { codex: {} } }, { notifyListeners: true })
    store.updateSettings(
      { softUsageCaps: { codex: { a: { sessionPercent: 30 } } } },
      { notifyListeners: true }
    )
    const afterRestore = manualSoftCapOverrides.resolve({
      provider: 'codex',
      accountId: 'a',
      floor: NOW,
      isManualPick: true,
      cap: { sessionPercent: 30 },
      reading: refreshed,
      now: NOW + 3_000,
      demand: { provider: 'codex', scope: 'all' }
    })
    expect(afterRestore.suppressedSoftCapWindows).toBeUndefined()
  })

  it('persists manual-pick suppressions across restart for Codex resume and Antigravity proactive switching and cleans up after reset', async () => {
    const dataFile = join(directory, 'state-restart.json')
    const storeBefore = createSqliteTestStore(Store, { dataFile })
    seedCodexAccountInStore(storeBefore, 'a')
    AGY_HOST_SELECTION.note({ selectedAccountId: 'agy-a', accounts: [] })
    storeBefore.updateSettings(
      {
        automaticAccountSwitching: true,
        activeCodexManagedAccountId: 'a',
        activeCodexManagedAccountIdsByRuntime: {
          host: 'a',
          wsl: {},
          hostPick: { id: 'a', by: 'person' }
        },
        softUsageCaps: {
          codex: { a: { sessionPercent: 30, weeklyPercent: 50 } },
          antigravity: { 'agy-a': { sessionPercent: 30, weeklyPercent: 50 } }
        }
      },
      { notifyListeners: false }
    )
    const beforeState = {
      codexReading: codexReading('a', 40, 10, NOW - 1_000),
      agyReading: agyReading(40, 10, NOW - 1_000)
    }
    wireHooks(storeBefore, beforeState)
    storeBefore.updateSettings(
      { automaticAccountSwitchFloors: { codex: NOW, antigravity: NOW } },
      { notifyListeners: true }
    )
    await storeBefore.flushAsync()
    await closeTestStores()

    // Simulate full app restart: wipe in-memory overrides and reopen Store from disk.
    manualSoftCapOverrides.reset()
    const storeAfter = createSqliteTestStore(Store, { dataFile })
    const afterState = {
      codexReading: codexReading('a', 40, 10, NOW + 5_000),
      agyReading: agyReading(40, 10, NOW + 5_000)
    }
    wireHooks(storeAfter, afterState)

    // 1. Codex resume stays unblocked on refreshed 40% session post-restart, but blocks when weekly hits 50%.
    expect(
      isCodexHostAccountBlocked({
        accountId: 'a',
        settings: storeAfter.getSettings(),
        observations: indexAccountUsageObservations(afterState.codexReading, []),
        now: NOW + 6_000
      })
    ).toBe(false)
    expect(
      isCodexHostAccountBlocked({
        accountId: 'a',
        settings: storeAfter.getSettings(),
        observations: indexAccountUsageObservations(codexReading('a', 40, 50, NOW + 7_000), []),
        now: NOW + 8_000
      })
    ).toBe(true)

    // 2. Antigravity proactive switch keeps agy-a selected post-restart on 40% session, then switches when weekly hits 50%.
    const agyA = makeAgyAccount('agy-a', agyReading(40, 10, NOW + 5_000))
    const agyB = makeAgyAccount('agy-b', agyReading(10, 10, NOW + 5_000))
    const parsed = new Map([
      [agyA.account.credentials, agyA.parsed],
      [agyB.account.credentials, agyB.parsed]
    ])
    let vault: AntigravityAccountVault = {
      selectedAccountId: 'agy-a',
      accounts: [agyA.account, agyB.account]
    }
    let liveAgy = agyReading(40, 10, NOW + 5_000)
    let rev = 1
    let currentNow = NOW + 6_000
    const agySettings: AccountSwitchSettings = {
      ...getDefaultSettings(directory),
      automaticAccountSwitching: true,
      automaticAccountSwitchFloors: { antigravity: NOW },
      softUsageCaps: { antigravity: { 'agy-a': { sessionPercent: 30, weeklyPercent: 50 } } }
    }
    const agySwitcher = createProactiveAntigravitySoftCapSwitcher({
      settings: () => agySettings,
      rateLimits: () => ({
        cachedAntigravityAccounts: () => [
          {
            accountId: 'agy-a',
            email: 'agy-a@example.test',
            active: true,
            selected: true,
            rateLimits: liveAgy
          }
        ],
        cachedUsageRevision: () => rev
      }),
      getService: async () => ({
        serializeAutomaticSwitch: createVaultMutationLock(),
        automaticSelectionBlock: async () => null,
        runPromptFreeUsageOp: async (op) =>
          op({
            store: { read: async () => vault },
            parseCredential: (raw) => parsed.get(raw)!
          })
      }),
      launchEnv: () => ({}),
      hasActiveStreamingTurn: () => false,
      select: async (_service, accountId, guard: AntigravitySelectionGuard) => {
        const beforeWrite = await guard.prepare()
        if (!beforeWrite) {
          throw new AntigravitySelectionSuperseded()
        }
        beforeWrite()
        vault = { ...vault, selectedAccountId: accountId }
        return { activeAccountId: accountId }
      },
      isSignInHoldingLogin: () => false,
      verifyPersonalGoogle: async () => true,
      reserveLoginWrite: () => () => {},
      now: () => currentNow
    })

    await expect(agySwitcher.check()).resolves.toEqual({ outcome: 'under-cap' })
    expect(vault.selectedAccountId).toBe('agy-a')

    currentNow = NOW + 9_000
    liveAgy = agyReading(40, 50, NOW + 8_500)
    rev += 1
    await expect(agySwitcher.check()).resolves.toMatchObject({
      outcome: 'switched',
      fromId: 'agy-a',
      toId: 'agy-b'
    })
    expect(vault.selectedAccountId).toBe('agy-b')

    // 3. Once the suppressed session window passes its saved reset timestamp, suppression clears and persisted state is cleaned up.
    const afterReset = NOW + 2 * HOUR + 5_000
    expect(
      isCodexHostAccountBlocked({
        accountId: 'a',
        settings: storeAfter.getSettings(),
        observations: indexAccountUsageObservations(
          codexReading('a', 35, 10, afterReset - 500, afterReset + 5 * HOUR),
          []
        ),
        now: afterReset
      })
    ).toBe(true)
    expect(storeAfter.getSettings().manualSoftCapOverrides?.codex).toBeUndefined()
  })
})
