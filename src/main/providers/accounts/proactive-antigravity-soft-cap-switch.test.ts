import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { createVaultMutationLock } from '../../antigravity/accounts/native-account-rename'
import type {
  AntigravityAccountVault,
  StoredAntigravityAccount
} from '../../antigravity/accounts/native-account-store'
import type { AntigravityNativeCredential } from '../../antigravity/credentials/native-credential-codec'
import {
  AntigravitySelectionSuperseded,
  type AntigravitySelectionGuard
} from '../../antigravity/credentials/native-account-selection-commit'
import type { AccountSwitchSettings } from './automatic-account-switch'
import { manualSoftCapOverrides } from './manual-soft-cap-override'
import { createProactiveAntigravitySoftCapSwitcher } from './proactive-antigravity-soft-cap-switch'
import { createProactiveSoftCapSwitcher } from './proactive-soft-cap-switch'

const NOW = 1_800_000_000_000
const HOUR = 60 * 60_000

afterEach(() => {
  manualSoftCapOverrides.clear()
  vi.useRealTimers()
})

function agyReading(
  sessionPercent: number,
  weeklyPercent = 10,
  updatedAt = NOW - 1_000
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
        resetsAt: NOW + 2 * HOUR,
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

function makeAccount(
  id: string,
  reading?: ProviderRateLimits
): { account: StoredAntigravityAccount; parsed: AntigravityNativeCredential } {
  const credentials = JSON.stringify({ id })
  const email = `${id}@example.test`
  const subject = `sub-${id}`
  const parsed: AntigravityNativeCredential = {
    contents: credentials,
    authMethod: 'consumer',
    identity: { issuer: 'https://accounts.google.com', subject, email },
    accessToken: `access-${id}`,
    refreshToken: `refresh-${id}`,
    accessTokenExpiresAt: NOW + HOUR,
    unified: false
  }
  const account: StoredAntigravityAccount = {
    id,
    email,
    subject,
    authMethod: 'consumer',
    credentials,
    createdAt: NOW - HOUR,
    updatedAt: NOW - HOUR,
    ...(reading
      ? {
          usage: [
            {
              target: { runtime: 'host', wslDistro: null },
              rateLimits: reading,
              source: 'active'
            }
          ]
        }
      : {})
  }
  return { account, parsed }
}

function createFakeAgyHarness(
  initialVault: AntigravityAccountVault,
  parsedByCred: Map<string, AntigravityNativeCredential>
) {
  let vault = initialVault
  const serializeAutomaticSwitch = createVaultMutationLock()
  const store = {
    read: async () => vault,
    write: async (next: AntigravityAccountVault) => {
      vault = next
    }
  }
  const service = {
    serializeAutomaticSwitch,
    automaticSelectionBlock: async () => null,
    runPromptFreeUsageOp: async <T>(
      op: (deps: {
        store: typeof store
        parseCredential: (raw: string) => AntigravityNativeCredential
      }) => Promise<T>
    ) =>
      op({
        store,
        parseCredential: (raw) => {
          const parsed = parsedByCred.get(raw)
          if (!parsed) {
            throw new Error('missing test credential')
          }
          return parsed
        }
      })
  }
  return {
    service,
    getVault: () => vault,
    setSelected: (id: string | null) => {
      vault = { ...vault, selectedAccountId: id }
    }
  }
}

describe('createProactiveAntigravitySoftCapSwitcher', () => {
  it('defers while an Antigravity turn is streaming, then switches proactively to an eligible backup once idle', async () => {
    const a = makeAccount('agy-a', agyReading(35, 10))
    const b = makeAccount('agy-b', agyReading(10, 10))
    const parsed = new Map([
      [a.account.credentials, a.parsed],
      [b.account.credentials, b.parsed]
    ])
    const harness = createFakeAgyHarness(
      { selectedAccountId: 'agy-a', accounts: [a.account, b.account] },
      parsed
    )
    const settings: AccountSwitchSettings = {
      ...getDefaultSettings('/tmp/orca-agy-test'),
      automaticAccountSwitching: true,
      softUsageCaps: { antigravity: { 'agy-a': { sessionPercent: 30 } } }
    }
    let streaming = true
    const select = vi.fn(
      async (_service: unknown, accountId: string, guard: AntigravitySelectionGuard) => {
        const beforeWrite = await guard.prepare()
        expect(beforeWrite).toBeTypeOf('function')
        beforeWrite?.()
        harness.setSelected(accountId)
        return { activeAccountId: accountId }
      }
    )

    const agySwitcher = createProactiveAntigravitySoftCapSwitcher({
      settings: () => settings,
      rateLimits: () => ({
        cachedAntigravityAccounts: () => [
          {
            accountId: 'agy-a',
            email: 'agy-a@example.test',
            active: true,
            selected: true,
            rateLimits: agyReading(35, 10)
          },
          {
            accountId: 'agy-b',
            email: 'agy-b@example.test',
            active: false,
            rateLimits: agyReading(10, 10)
          }
        ],
        cachedUsageRevision: () => 1
      }),
      getService: async () => harness.service,
      launchEnv: () => ({}),
      hasActiveStreamingTurn: () => streaming,
      select,
      isSignInHoldingLogin: () => false,
      verifyPersonalGoogle: async () => true,
      reserveLoginWrite: () => () => {},
      now: () => NOW
    })

    const unified = createProactiveSoftCapSwitcher({
      settings: () => settings,
      saveState: () => {},
      rateLimits: () => null,
      launchEnv: () => ({}),
      hostLaunchHome: async () => null,
      canPrepare: () => true,
      select: () => undefined,
      checkAntigravity: () => agySwitcher.check(),
      now: () => NOW
    })

    await expect(unified.check('antigravity')).resolves.toEqual({ outcome: 'deferred-streaming' })
    expect(harness.getVault().selectedAccountId).toBe('agy-a')

    streaming = false
    await expect(unified.check('antigravity')).resolves.toMatchObject({
      outcome: 'switched',
      fromId: 'agy-a',
      toId: 'agy-b'
    })
    expect(harness.getVault().selectedAccountId).toBe('agy-b')
  })

  it('respects manual-pick floors, disabled switching, non-personal auth, WSL guest guard, and keeps A selected when all backups are capped', async () => {
    const a = makeAccount('agy-a', agyReading(35, 10))
    const b = makeAccount('agy-b', agyReading(10, 55))
    const parsed = new Map([
      [a.account.credentials, a.parsed],
      [b.account.credentials, b.parsed]
    ])
    const harness = createFakeAgyHarness(
      { selectedAccountId: 'agy-a', accounts: [a.account, b.account] },
      parsed
    )
    let settings: AccountSwitchSettings = {
      ...getDefaultSettings('/tmp/orca-agy-test'),
      automaticAccountSwitching: true,
      softUsageCaps: {
        antigravity: {
          'agy-a': { sessionPercent: 30 },
          'agy-b': { weeklyPercent: 50 }
        }
      }
    }
    let agyHostReady = true
    const select = vi.fn(async () => ({ activeAccountId: 'agy-b' }))

    const switcher = createProactiveAntigravitySoftCapSwitcher({
      settings: () => settings,
      rateLimits: () => ({
        cachedAntigravityAccounts: () => [
          {
            accountId: 'agy-a',
            email: 'agy-a@example.test',
            active: true,
            selected: true,
            rateLimits: agyReading(35, 10)
          },
          {
            accountId: 'agy-b',
            email: 'agy-b@example.test',
            active: false,
            rateLimits: agyReading(10, 55)
          }
        ],
        cachedUsageRevision: () => 1
      }),
      getService: async () => harness.service,
      isAgyHostReady: async () => agyHostReady,
      launchEnv: () => ({}),
      hasActiveStreamingTurn: () => false,
      select,
      isSignInHoldingLogin: () => false,
      verifyPersonalGoogle: async () => true,
      reserveLoginWrite: () => () => {},
      now: () => NOW
    })

    // All backups soft-capped -> stays on agy-a with all-soft-capped skip reason.
    await expect(switcher.check()).resolves.toEqual({
      outcome: 'skipped',
      reason: 'all-soft-capped'
    })
    expect(harness.getVault().selectedAccountId).toBe('agy-a')
    expect(select).not.toHaveBeenCalled()

    // Manual-pick floor newer than reading returns before-floor.
    settings = {
      ...settings,
      softUsageCaps: { antigravity: { 'agy-a': { sessionPercent: 30 } } },
      automaticAccountSwitchFloors: { antigravity: NOW }
    }
    await expect(switcher.check()).resolves.toEqual({ outcome: 'before-floor' })

    // Non-personal Antigravity chat auth (API key) refuses proactive switching.
    settings = {
      ...settings,
      automaticAccountSwitchFloors: {},
      antigravityChatAuth: { method: 'gemini-api-key' }
    }
    await expect(switcher.check()).resolves.toEqual({ outcome: 'external-login' })

    // WSL guest process skips host Antigravity switching cleanly.
    settings = { ...settings, antigravityChatAuth: undefined }
    agyHostReady = false
    await expect(switcher.check()).resolves.toEqual({ outcome: 'disabled' })

    // Disabled automatic switching returns disabled.
    agyHostReady = true
    settings = { ...settings, automaticAccountSwitching: false }
    await expect(switcher.check()).resolves.toEqual({ outcome: 'disabled' })
  })

  it('re-runs automatically when settings unpause a backup mid-flight', async () => {
    const a = makeAccount('agy-a', agyReading(35, 10))
    const b = makeAccount('agy-b', agyReading(10, 10))
    const parsed = new Map([
      [a.account.credentials, a.parsed],
      [b.account.credentials, b.parsed]
    ])
    const harness = createFakeAgyHarness(
      { selectedAccountId: 'agy-a', accounts: [a.account, b.account] },
      parsed
    )
    let settings: AccountSwitchSettings = {
      ...getDefaultSettings('/tmp/orca-agy-test'),
      automaticAccountSwitching: true,
      pausedAccounts: { antigravity: ['agy-b'] },
      softUsageCaps: { antigravity: { 'agy-a': { sessionPercent: 30 } } }
    }
    const firstReadEntered = Promise.withResolvers<void>()
    const releaseFirstRead = Promise.withResolvers<void>()
    let readCalls = 0
    const gatedService = {
      ...harness.service,
      runPromptFreeUsageOp: async <T>(
        op: (deps: {
          store: {
            read: () => Promise<AntigravityAccountVault>
            write: (next: AntigravityAccountVault) => Promise<void>
          }
          parseCredential: (raw: string) => AntigravityNativeCredential
        }) => Promise<T>
      ) =>
        harness.service.runPromptFreeUsageOp(({ store, parseCredential }) =>
          op({
            store: {
              read: async () => {
                readCalls += 1
                if (readCalls === 1) {
                  firstReadEntered.resolve()
                  await releaseFirstRead.promise
                }
                return store.read()
              },
              write: store.write
            },
            parseCredential
          })
        )
    }
    const switcher = createProactiveAntigravitySoftCapSwitcher({
      settings: () => settings,
      rateLimits: () => ({
        cachedAntigravityAccounts: () => [
          {
            accountId: 'agy-a',
            email: 'agy-a@example.test',
            active: true,
            selected: true,
            rateLimits: agyReading(35, 10)
          }
        ],
        cachedUsageRevision: () => 1
      }),
      getService: async () => gatedService,
      launchEnv: () => ({}),
      hasActiveStreamingTurn: () => false,
      select: async (_service, accountId, guard) => {
        const beforeWrite = await guard.prepare()
        expect(beforeWrite).toBeTypeOf('function')
        if (!beforeWrite) {
          throw new AntigravitySelectionSuperseded()
        }
        beforeWrite()
        harness.setSelected(accountId)
        return { activeAccountId: accountId }
      },
      isSignInHoldingLogin: () => false,
      verifyPersonalGoogle: async () => true,
      reserveLoginWrite: () => () => {},
      now: () => NOW
    })

    const first = switcher.check()
    await firstReadEntered.promise
    settings = { ...settings, pausedAccounts: {} }
    const second = switcher.check()
    releaseFirstRead.resolve()

    await expect(first).resolves.toEqual({ outcome: 'superseded' })
    await expect(second).resolves.toMatchObject({
      outcome: 'switched',
      fromId: 'agy-a',
      toId: 'agy-b'
    })
    expect(harness.getVault().selectedAccountId).toBe('agy-b')
  })

  it('keeps a manually picked Antigravity account past its post-pick refresh until reset or another window crosses its cap', async () => {
    const a = makeAccount('agy-a', agyReading(40, 10, NOW - 1_000))
    const b = makeAccount('agy-b', agyReading(10, 10, NOW - 1_000))
    const parsed = new Map([
      [a.account.credentials, a.parsed],
      [b.account.credentials, b.parsed]
    ])
    const harness = createFakeAgyHarness(
      { selectedAccountId: 'agy-a', accounts: [a.account, b.account] },
      parsed
    )
    let currentNow = NOW
    let liveReading = agyReading(40, 10, NOW - 1_000)
    let rev = 1
    const settings: AccountSwitchSettings = {
      ...getDefaultSettings('/tmp/orca-agy-test'),
      automaticAccountSwitching: true,
      automaticAccountSwitchFloors: { antigravity: NOW },
      softUsageCaps: { antigravity: { 'agy-a': { sessionPercent: 30, weeklyPercent: 50 } } }
    }
    const select = vi.fn(
      async (_service: unknown, accountId: string, guard: AntigravitySelectionGuard) => {
        const beforeWrite = await guard.prepare()
        expect(beforeWrite).toBeTypeOf('function')
        if (!beforeWrite) {
          throw new AntigravitySelectionSuperseded()
        }
        beforeWrite()
        harness.setSelected(accountId)
        return { activeAccountId: accountId }
      }
    )

    const switcher = createProactiveAntigravitySoftCapSwitcher({
      settings: () => settings,
      rateLimits: () => ({
        cachedAntigravityAccounts: () => [
          {
            accountId: 'agy-a',
            email: 'agy-a@example.test',
            active: true,
            selected: true,
            rateLimits: liveReading
          }
        ],
        cachedUsageRevision: () => rev
      }),
      getService: async () => harness.service,
      launchEnv: () => ({}),
      hasActiveStreamingTurn: () => false,
      select,
      isSignInHoldingLogin: () => false,
      verifyPersonalGoogle: async () => true,
      reserveLoginWrite: () => () => {},
      now: () => currentNow
    })

    // Pre-floor reading captures suppressed session window.
    await expect(switcher.check()).resolves.toEqual({ outcome: 'before-floor' })

    // Post-pick forced refresh with newer updatedAt > floor keeps agy-a selected.
    currentNow = NOW + 2_000
    liveReading = agyReading(40, 10, NOW + 1_500)
    rev += 1
    await expect(switcher.check()).resolves.toEqual({ outcome: 'under-cap' })
    expect(harness.getVault().selectedAccountId).toBe('agy-a')
    expect(select).not.toHaveBeenCalled()

    // Weekly window crossing 50% after manual pick triggers switch to agy-b.
    currentNow = NOW + 10_000
    liveReading = agyReading(40, 50, NOW + 9_500)
    rev += 1
    await expect(switcher.check()).resolves.toMatchObject({
      outcome: 'switched',
      fromId: 'agy-a',
      toId: 'agy-b'
    })
    expect(harness.getVault().selectedAccountId).toBe('agy-b')
  })

  it('keeps login-write reservation held until a timed-out select settles and rejects late write callbacks after timeout', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const a = makeAccount('agy-a', agyReading(35, 10))
    const b = makeAccount('agy-b', agyReading(10, 10))
    const parsed = new Map([
      [a.account.credentials, a.parsed],
      [b.account.credentials, b.parsed]
    ])

    // Case A: reservation acquired before timeout stays held until selectP settles, then releases.
    const harnessA = createFakeAgyHarness(
      { selectedAccountId: 'agy-a', accounts: [a.account, b.account] },
      parsed
    )
    const settings: AccountSwitchSettings = {
      ...getDefaultSettings('/tmp/orca-agy-test'),
      automaticAccountSwitching: true,
      softUsageCaps: { antigravity: { 'agy-a': { sessionPercent: 30 } } }
    }
    let activeReservations = 0
    const reserveLoginWrite = () => {
      if (activeReservations > 0) {
        return undefined
      }
      activeReservations += 1
      let released = false
      return () => {
        if (!released) {
          released = true
          activeReservations -= 1
        }
      }
    }
    const selectADone = Promise.withResolvers<{ activeAccountId: string | null } | undefined>()
    const acquiredA = Promise.withResolvers<void>()
    let nowA = NOW
    const switcherA = createProactiveAntigravitySoftCapSwitcher({
      settings: () => settings,
      rateLimits: () => ({
        cachedAntigravityAccounts: () => [
          {
            accountId: 'agy-a',
            email: 'agy-a@example.test',
            active: true,
            selected: true,
            rateLimits: agyReading(35, 10)
          }
        ],
        cachedUsageRevision: () => 1
      }),
      getService: async () => harnessA.service,
      launchEnv: () => ({}),
      hasActiveStreamingTurn: () => false,
      select: async (_service, _accountId, guard) => {
        const beforeWrite = await guard.prepare()
        if (!beforeWrite) {
          throw new AntigravitySelectionSuperseded()
        }
        beforeWrite()
        acquiredA.resolve()
        return selectADone.promise
      },
      isSignInHoldingLogin: () => false,
      verifyPersonalGoogle: async () => true,
      reserveLoginWrite,
      now: () => nowA
    })

    const attemptA = switcherA.check()
    await acquiredA.promise
    expect(activeReservations).toBe(1)

    nowA = NOW + 20_000
    await vi.advanceTimersByTimeAsync(15_000)
    await expect(attemptA).resolves.toEqual({ outcome: 'superseded' })
    // Still held while selectP is publishing/verifying!
    expect(activeReservations).toBe(1)

    selectADone.resolve({ activeAccountId: 'agy-b' })
    await Promise.resolve()
    await Promise.resolve()
    expect(activeReservations).toBe(0)

    // Case B: prepare finished before timeout, late write callback runs AFTER timeout -> rejected, zero leak.
    const harnessB = createFakeAgyHarness(
      { selectedAccountId: 'agy-a', accounts: [a.account, b.account] },
      parsed
    )
    const preparedB = Promise.withResolvers<() => void>()
    const finishB = Promise.withResolvers<{ activeAccountId: string | null } | undefined>()
    let nowB = NOW
    const switcherB = createProactiveAntigravitySoftCapSwitcher({
      settings: () => settings,
      rateLimits: () => ({
        cachedAntigravityAccounts: () => [
          {
            accountId: 'agy-a',
            email: 'agy-a@example.test',
            active: true,
            selected: true,
            rateLimits: agyReading(35, 10)
          }
        ],
        cachedUsageRevision: () => 1
      }),
      getService: async () => harnessB.service,
      launchEnv: () => ({}),
      hasActiveStreamingTurn: () => false,
      select: async (_service, _accountId, guard) => {
        const beforeWrite = await guard.prepare()
        if (!beforeWrite) {
          throw new AntigravitySelectionSuperseded()
        }
        preparedB.resolve(beforeWrite)
        return finishB.promise
      },
      isSignInHoldingLogin: () => false,
      verifyPersonalGoogle: async () => true,
      reserveLoginWrite,
      now: () => nowB
    })

    const attemptB = switcherB.check()
    const lateBeforeWrite = await preparedB.promise
    nowB = NOW + 20_000
    await vi.advanceTimersByTimeAsync(15_000)
    await expect(attemptB).resolves.toEqual({ outcome: 'superseded' })
    expect(() => lateBeforeWrite()).toThrow(AntigravitySelectionSuperseded)
    expect(activeReservations).toBe(0)
    finishB.resolve(undefined)
  })
})
