import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ClaudeManagedAccount } from '../../../shared/agent-accounts/managed-account-types'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import { installClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { ClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-router'
import { claudeStateFile } from '../../claude-accounts/sign-in/claude-account-folder'
import {
  clearProviderCooldownKeys,
  liftedCooldownKeysFromReading,
  readingProvesWindowReset
} from './automatic-account-cooldown-recovery'
import { AutomaticAccountRecoveryCoordinator } from './automatic-account-recovery'
import type { AccountSwitchSettings } from './automatic-account-switch'
import { pruneRemovedAgyCooldownsOnStore } from './automatic-switch-source-recording'
import { Store } from '../../persistence/loading-store/store'
import { nextAutomaticAccountSwitchState } from '../../../shared/settings/host-owned-settings'
import { HostAccountMutationQueue, writeHostSwitchState } from './host-account-mutation-queue'
import { selectNextHostAccount } from './next-account-resolution'

const NOW = 1_800_000_000_000
const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR

const fakeClaude = (id: string): ClaudeManagedAccount => ({
  id,
  email: `${id}@example.test`,
  authMethod: 'subscription-oauth',
  managedAuthPath: '',
  createdAt: NOW - DAY,
  updatedAt: NOW - DAY,
  lastAuthenticatedAt: NOW - DAY
})

const claudeReading = (
  accountId: string,
  session: ProviderRateLimits['session'],
  weekly: ProviderRateLimits['weekly'] = null
): ProviderRateLimits => ({
  provider: 'claude',
  status: 'ok',
  error: null,
  updatedAt: NOW,
  session,
  weekly,
  usageMetadata: { readingAccount: { accountId, runtime: 'host', wslDistro: null } }
})

async function withSeededClaudeHarness(
  ids: readonly string[],
  initialCooldowns: Record<string, number>,
  run: (ctx: {
    queue: HostAccountMutationQueue
    store: Store
    advance: (at: number) => void
    router: ClaudeProfileRouter
    getSettings: () => AccountSwitchSettings
    saveState: (patch: Partial<ReturnType<typeof getDefaultSettings>>) => void
    coordinator: AutomaticAccountRecoveryCoordinator
    fireTimer: (at: number) => void
    timerDelay: () => number | undefined
    selectedHistory: string[]
    networkRequests: ReturnType<typeof vi.fn>
  }) => Promise<void>
) {
  const root = await mkdtemp(join(tmpdir(), 'orca-recovery-'))
  try {
    let currentTime = NOW
    const initial: ReturnType<typeof getDefaultSettings> = {
      ...getDefaultSettings(root),
      automaticAccountSwitching: true,
      activeClaudeManagedAccountId: 'b',
      activeClaudeManagedAccountIdsByRuntime: { host: 'b', wsl: {} },
      claudeManagedAccounts: ids.map(fakeClaude),
      providerAccountOrder: { claude: [...ids] },
      accountCooldowns: { claude: initialCooldowns }
    }
    const store = new Store({
      serializedState: JSON.stringify({ settings: initial }),
      dataFile: join(root, 'profile.json')
    })
    const queue = new HostAccountMutationQueue('claude', store)
    const router = new ClaudeProfileRouter({
      getSettings: () => store.getSettings(),
      dataRoot: root,
      userHome: root,
      env: {}
    })
    installClaudeProfileRouter(router)
    for (const id of ids) {
      const home = router.accountHome(id)
      await mkdir(home, { recursive: true })
      await writeFile(
        claudeStateFile(home, root),
        JSON.stringify({ oauthAccount: { emailAddress: `${id}@example.test` } })
      )
      await writeFile(
        join(home, '.credentials.json'),
        JSON.stringify({ claudeAiOauth: { accessToken: `tok-${id}`, expiresAt: NOW + DAY } })
      )
    }
    const saveState = (patch: Partial<ReturnType<typeof getDefaultSettings>>) => {
      store.updateSettings(patch, { notifyListeners: true })
    }
    const networkRequests = vi.fn()
    const selectedHistory: string[] = []
    let timer: { run: () => void; delayMs: number } | null = null
    const coordinator = new AutomaticAccountRecoveryCoordinator({
      settings: () => store.getSettings(),
      saveState: (patch) => writeHostSwitchState(store, patch),
      onSettingsChanged: (l) => store.onSettingsChanged(l),
      rateLimits: () => ({ cachedAccountUsage: () => new Map() }),
      hostAccountSelection: () => ({
        accountMutationIdle: queue.idle,
        whenAccountMutationIdle: () => queue.whenIdle(),
        selectHostAccountIfIdle: async (id, beforeCommit) => {
          beforeCommit(() => true)
          selectedHistory.push(id)
          saveState({
            activeClaudeManagedAccountId: id,
            activeClaudeManagedAccountIdsByRuntime: { host: id, wsl: {} }
          })
          return { activeAccountId: id }
        }
      }),
      launchEnv: () => ({}),
      hostLaunchHome: async () => ({
        variable: 'CLAUDE_CONFIG_DIR',
        path: router.accountHome(store.getSettings().activeClaudeManagedAccountId ?? 'b')
      }),
      managedDataService: () => ({
        recoverOpenCode: async () => {}
      }),
      setTimer: (fn, delayMs) => {
        timer = { run: fn, delayMs }
        return {
          cancel: () => {
            if (timer?.run === fn) {
              timer = null
            }
          }
        }
      },
      now: () => currentTime
    })
    try {
      await run({
        router,
        store,
        queue,
        advance: (at) => {
          currentTime = at
        },
        getSettings: () => store.getSettings(),
        saveState,
        coordinator,
        fireTimer: (at) => {
          currentTime = at
          timer?.run()
        },
        timerDelay: () => timer?.delayMs,
        selectedHistory,
        networkRequests
      })
    } finally {
      coordinator.dispose()
    }
  } finally {
    installClaudeProfileRouter(undefined)
    await rm(root, { recursive: true, force: true })
  }
}

describe('readingProvesWindowReset anti-flapping guard', () => {
  it('rejects stale under-100% same-window readings and accepts genuine resets', () => {
    const win = (usedPercent: number, windowMinutes: number, resetsAt: number | null) => ({
      usedPercent,
      windowMinutes,
      resetsAt,
      resetDescription: null
    })
    const resetAt = NOW + 3 * HOUR
    expect(
      readingProvesWindowReset([win(85, 300, resetAt), win(40, 10080, NOW + 5 * DAY)], resetAt, NOW)
    ).toBe(false)
    expect(readingProvesWindowReset([win(100, 300, NOW + 5 * HOUR)], resetAt, NOW)).toBe(false)
    const weeklyReset = NOW + 5 * DAY
    expect(
      readingProvesWindowReset(
        [win(0, 300, NOW + 5 * HOUR), win(95, 10080, weeklyReset)],
        weeklyReset,
        NOW
      )
    ).toBe(false)
    expect(readingProvesWindowReset([win(0, 300, null)], resetAt, NOW)).toBe(true)
    expect(readingProvesWindowReset([win(5, 300, NOW + 5 * HOUR)], resetAt, NOW)).toBe(true)
    // Partial/null-reset readings must NOT lift a shorter cooldown via a longer weekly window.
    expect(readingProvesWindowReset([null, win(40, 10080, NOW + 5 * DAY)], resetAt, NOW)).toBe(
      false
    )
    expect(
      readingProvesWindowReset([win(85, 300, null), win(40, 10080, NOW + 5 * DAY)], resetAt, NOW)
    ).toBe(false)
    expect(readingProvesWindowReset([win(85, 300, NOW + 3 * HOUR)], NOW + 5 * HOUR, NOW)).toBe(
      false
    )
  })

  it('evaluates Antigravity per-group buckets independently', () => {
    const resetAt = NOW + 2 * HOUR
    const base: ProviderRateLimits = {
      provider: 'antigravity',
      status: 'ok',
      error: null,
      updatedAt: NOW,
      session: null,
      weekly: null
    }
    expect(
      liftedCooldownKeysFromReading(
        {
          ...base,
          buckets: [
            {
              id: 'gemini-5h',
              name: 'Gemini',
              usedPercent: 90,
              windowMinutes: 300,
              resetsAt: resetAt,
              resetDescription: null
            }
          ]
        },
        'a',
        { 'a:gemini': resetAt },
        NOW
      )
    ).toEqual([])
    expect(
      liftedCooldownKeysFromReading(
        {
          ...base,
          buckets: [
            {
              id: 'gemini-5h',
              name: 'Gemini',
              usedPercent: 0,
              windowMinutes: 300,
              resetsAt: NOW + 5 * HOUR,
              resetDescription: null
            }
          ]
        },
        'a',
        { 'a:gemini': resetAt },
        NOW
      )
    ).toEqual(['a:gemini'])
  })
})

describe('AutomaticAccountRecoveryCoordinator end-to-end host switch-back', () => {
  afterEach(() => installClaudeProfileRouter(undefined))

  it('arms on a published charge and recovers overdue marks on Refresh even after a concurrent charge', async () => {
    await withSeededClaudeHarness(
      ['a', 'b', 'c'],
      {},
      async ({ store, advance, timerDelay, coordinator, selectedHistory }) => {
        const changes: string[][] = []
        store.onSettingsChanged((patch) => changes.push(Object.keys(patch)))
        writeHostSwitchState(store, { automaticAccountSwitchHandledCuts: { claude: ['cut'] } })
        expect(changes).toEqual([])
        writeHostSwitchState(store, {
          accountCooldowns: { claude: { a: NOW + HOUR, c: NOW + HOUR } }
        })
        expect(changes).toEqual([['accountCooldowns']])
        expect(timerDelay()).toBe(HOUR)
        advance(NOW + HOUR)
        const next = nextAutomaticAccountSwitchState(
          store.getSettings(),
          'claude',
          'd',
          NOW + DAY,
          [],
          NOW + HOUR
        )
        expect(next.accountCooldowns?.claude).toEqual({
          a: NOW + HOUR,
          c: NOW + HOUR,
          d: NOW + DAY
        })
        coordinator.handleUsageEvent({
          kind: 'reading',
          limits: claudeReading('c', null),
          explicitAccountKey: 'c'
        })
        expect(store.getSettings().accountCooldowns?.claude).toEqual({})
        await vi.waitFor(() => expect(selectedHistory).toEqual(['a']))
      }
    )
  })

  it('recovers an expired startup mark', async () => {
    await withSeededClaudeHarness(['a', 'b'], { a: NOW }, async ({ selectedHistory }) => {
      await vi.waitFor(() => expect(selectedHistory).toEqual(['a']))
    })
  })

  it.each(['idle', 'manual', 'disabled', 'disposed'])(
    'hands expiry to the queue tail only while still current (%s)',
    async (mode) => {
      await withSeededClaudeHarness(
        ['a', 'b', 'c'],
        { a: NOW + HOUR },
        async ({ queue, fireTimer, coordinator, saveState, selectedHistory, store }) => {
          const gate = Promise.withResolvers<void>()
          const work = queue.person(async () => {
            await gate.promise
            if (mode === 'manual') {
              saveState({
                activeClaudeManagedAccountId: 'c',
                activeClaudeManagedAccountIdsByRuntime: { host: 'c', wsl: {} }
              })
            }
          })
          fireTimer(NOW + HOUR)
          if (mode === 'disabled') {
            saveState({ automaticAccountSwitching: false })
            saveState({ automaticAccountSwitching: true })
          }
          if (mode === 'disposed') {
            coordinator.dispose()
          }
          gate.resolve()
          await work
          await queue.whenIdle()
          if (mode === 'idle') {
            await vi.waitFor(() => expect(selectedHistory).toEqual(['a']))
          } else {
            expect(store.getSettings().activeClaudeManagedAccountId).toBe(
              mode === 'manual' ? 'c' : 'b'
            )
            expect(selectedHistory).toEqual([])
          }
        }
      )
    }
  )

  it('returns to A at reset with zero requests, keeps B untouched, and picks A top-down on B limit', async () => {
    const resetAt = NOW + 3 * HOUR
    await withSeededClaudeHarness(
      ['a', 'b', 'c'],
      { a: resetAt },
      async ({ router, getSettings, fireTimer, timerDelay, selectedHistory, networkRequests }) => {
        expect(timerDelay()).toBe(3 * HOUR)
        expect(getSettings().activeClaudeManagedAccountId).toBe('b')
        expect(networkRequests).not.toHaveBeenCalled()

        fireTimer(resetAt)
        await vi.waitFor(() => expect(getSettings().activeClaudeManagedAccountId).toBe('a'))
        expect(selectedHistory).toEqual(['a'])
        expect(getSettings().accountCooldowns?.claude).toEqual({})
        expect(networkRequests).not.toHaveBeenCalled()

        const nextFromB = await selectNextHostAccount({
          provider: 'claude',
          settings: getSettings(),
          observations: undefined,
          cooldowns: getSettings().accountCooldowns?.claude,
          launchEnv: {},
          activeAccount: { id: 'b', home: router.accountHome('b') },
          affectedChats: [],
          skipHistoryCheck: true,
          now: resetAt
        })
        expect(nextFromB).toMatchObject({ id: 'a' })
      }
    )
  })

  it('lifts A on Refresh early reset or reset credit, ignores stale readings, and respects manual B', async () => {
    const resetAt = NOW + 3 * HOUR
    await withSeededClaudeHarness(
      ['a', 'b'],
      { a: resetAt },
      async ({ getSettings, saveState, coordinator }) => {
        coordinator.handleUsageEvent({
          kind: 'reading',
          limits: claudeReading('a', {
            usedPercent: 23,
            windowMinutes: 300,
            resetsAt: resetAt,
            resetDescription: null
          }),
          explicitAccountKey: 'a'
        })
        expect(getSettings().accountCooldowns?.claude?.a).toBe(resetAt)
        expect(getSettings().activeClaudeManagedAccountId).toBe('b')

        coordinator.handleUsageEvent({
          kind: 'reading',
          limits: claudeReading('a', {
            usedPercent: 0,
            windowMinutes: 300,
            resetsAt: null,
            resetDescription: null
          }),
          explicitAccountKey: 'a'
        })
        await vi.waitFor(() => expect(getSettings().activeClaudeManagedAccountId).toBe('a'))
        expect(getSettings().accountCooldowns?.claude).toEqual({})

        saveState({
          activeClaudeManagedAccountId: 'b',
          activeClaudeManagedAccountIdsByRuntime: { host: 'b', wsl: {} },
          accountCooldowns: { claude: { a: resetAt } }
        })
        coordinator.handleUsageEvent({ kind: 'resetCredit', provider: 'claude', accountKey: 'a' })
        await vi.waitFor(() => expect(getSettings().activeClaudeManagedAccountId).toBe('a'))

        saveState({
          activeClaudeManagedAccountId: 'b',
          activeClaudeManagedAccountIdsByRuntime: { host: 'b', wsl: {} },
          accountCooldowns: { claude: {} }
        })
        coordinator.reschedule()
        await Promise.resolve()
        expect(getSettings().activeClaudeManagedAccountId).toBe('b')
      }
    )
  })

  it('rearms the earliest deadline after removing a host Antigravity account', async () => {
    await withSeededClaudeHarness(
      ['a', 'b'],
      { a: NOW + DAY },
      async ({ store, timerDelay, saveState }) => {
        saveState({
          accountCooldowns: { claude: { a: NOW + DAY }, antigravity: { 'removed:3p': NOW + HOUR } }
        })
        expect(timerDelay()).toBe(HOUR)
        pruneRemovedAgyCooldownsOnStore(store, 'removed')
        expect(timerDelay()).toBe(DAY)
      }
    )
  })

  it('expires historical Devin marks without returning Devin and recovers OpenCode on its own deadline', async () => {
    let currentTime = NOW
    const resetAt = NOW + HOUR
    let active = 'b'
    let selections = 0
    let settings: AccountSwitchSettings = {
      ...getDefaultSettings('/tmp'),
      automaticAccountSwitching: true,
      accountCooldowns: {
        opencode: { a: resetAt },
        devin: { removed: NOW, a: NOW + 100, b: resetAt }
      }
    }
    const timer: { run?: () => void; delay?: number } = {}
    const coordinator = new AutomaticAccountRecoveryCoordinator({
      settings: () => settings,
      saveState: (patch) => {
        settings = { ...settings, ...patch }
      },
      rateLimits: () => null,
      hostAccountSelection: () => null,
      launchEnv: () => ({}),
      hostLaunchHome: async () => null,
      managedDataService: () => ({
        recoverOpenCode: async (choose) => {
          selections++
          active =
            choose({
              accounts: ['a', 'b'].map((id) => ({
                id,
                label: id,
                integrations: [],
                createdAt: NOW
              })),
              activeAccountId: active
            }) ?? active
        }
      }),
      setTimer: (run, delay) => {
        timer.run = run
        timer.delay = delay
        return { cancel: () => {} }
      },
      now: () => currentTime
    })
    expect(settings.accountCooldowns?.devin).toEqual({ a: NOW + 100, b: resetAt })
    expect(timer.delay).toBe(100)
    currentTime += 100
    timer.run?.()
    expect(settings.accountCooldowns?.devin).toEqual({ b: resetAt })
    expect(selections).toBe(0)
    expect(timer.delay).toBe(HOUR - 100)
    currentTime = resetAt
    timer.run?.()
    expect(active).toBe('a')
    expect(selections).toBe(1)
    expect(settings.accountCooldowns?.opencode).toEqual({})
    expect(settings.accountCooldowns?.devin).toEqual({})
    coordinator.dispose()
  })

  it('clears cooldown when the user picks an account by hand and never clears host cooldown on a WSL pick', async () => {
    let settings: AccountSwitchSettings = {
      ...getDefaultSettings('/tmp'),
      activeClaudeManagedAccountId: 'a',
      activeClaudeManagedAccountIdsByRuntime: { host: 'a', wsl: {} },
      accountCooldowns: { claude: { a: NOW + HOUR } }
    }
    const queue = new HostAccountMutationQueue('claude', {
      getSettings: () => settings,
      updateSettings: (patch) => {
        settings = { ...settings, ...patch }
      }
    })
    // A targetless pick of a WSL account leaves host on 'a' and must not clear 'a's cooldown.
    await queue.person(async () => {}, { clearSelectedCooldownForAccountId: 'wsl-1' })
    expect(settings.accountCooldowns?.claude).toEqual({ a: NOW + HOUR })
    // Picking host account 'a' by hand clears its cooldown even when already selected.
    await queue.person(async () => {}, { clearSelectedCooldownForAccountId: 'a' })
    expect(settings.accountCooldowns?.claude).toEqual({})
    const cleared = clearProviderCooldownKeys(
      { accountCooldowns: { opencode: { a: NOW + HOUR, b: NOW + HOUR } } },
      'opencode',
      ['a']
    )
    expect(cleared?.accountCooldowns?.opencode).toEqual({ b: NOW + HOUR })
  })
})
