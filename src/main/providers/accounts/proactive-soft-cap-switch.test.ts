import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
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
import {
  assertCodexAutomaticResumeOwnerEligible,
  isCodexHostAccountBlocked,
  isCodexHostHomeBlocked,
  resolveEligibleSelectedCodexTarget
} from '../../codex/history/resume/codex-resume-account-eligibility'
import { hasActiveTurnForProvider } from '../../native-chat/agent-session-wire/host/structured-agent-session-conversation-reads'
import { createAccountRecoveryDeps } from '../../runtime/agent-session/installation/account-recovery-turn-feed'
import { switchTargetHold } from '../../runtime/agent-session/installation/switch-target-hold'
import { hasClaudeNonSubscriptionSettingsEnv } from './account-recovery-history'
import { HostAccountMutationQueue } from './host-account-mutation-queue'
import { manualSoftCapOverrides } from './manual-soft-cap-override'
import { createProactiveSoftCapSwitcher } from './proactive-soft-cap-switch'
import { resolveProviderHostHome } from './provider-soft-cap-hooks'
import type { AccountSwitchSettings } from './automatic-account-switch'

const NOW = 1_800_000_000_000
const HOUR = 60 * 60_000

const cleanupDirs: string[] = []
afterEach(async () => {
  manualSoftCapOverrides.clear()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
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
  it('commits through HostAccountMutationQueue while its own selection is queued, and yields to newer person mutations', async () => {
    const { settings } = await seedCodexAccounts(['a', 'b'])
    settings.softUsageCaps = { codex: { a: { sessionPercent: 30 } } }
    let currentSettings: AccountSwitchSettings = settings
    let streaming = true
    const queue = new HostAccountMutationQueue('codex', {
      getSettings: () => currentSettings,
      updateSettings: (patch) => {
        currentSettings = { ...currentSettings, ...patch }
      }
    })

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
        cachedUsageRevision: () => 1
      }),
      launchEnv: () => ({}),
      hostLaunchHome: async () => ({
        variable: 'CODEX_HOME',
        path: currentSettings.codexManagedAccounts?.[0]?.managedHomePath ?? ''
      }),
      canPrepare: () => queue.idle(),
      hasActiveStreamingTurn: () => streaming,
      select: (_provider, id, beforeCommit) =>
        queue.automaticSwitchIfIdle(async (stillIdle) => {
          // Inside automaticSwitchIfIdle, queue.idle() is false for this own flight.
          expect(queue.idle()).toBe(false)
          beforeCommit(stillIdle)
          currentSettings = {
            ...currentSettings,
            activeCodexManagedAccountId: id,
            activeCodexManagedAccountIdsByRuntime: {
              host: id,
              wsl: {},
              hostPick: { id, by: 'automatic' }
            }
          }
          return { activeAccountId: id }
        }),
      now: () => NOW
    })

    await expect(switcher.check('codex')).resolves.toEqual({ outcome: 'deferred-streaming' })
    expect(currentSettings.activeCodexManagedAccountId).toBe('a')

    streaming = false
    await expect(switcher.check('codex')).resolves.toMatchObject({
      outcome: 'switched',
      fromId: 'a',
      toId: 'b'
    })
    expect(currentSettings.activeCodexManagedAccountId).toBe('b')
    expect(currentSettings.accountCooldowns?.codex).toBeUndefined()

    // When a newer person mutation queues behind an in-flight automatic select, stillIdle() rejects commit.
    currentSettings = {
      ...currentSettings,
      activeCodexManagedAccountId: 'a',
      activeCodexManagedAccountIdsByRuntime: { host: 'a', wsl: {} }
    }
    const personArrived = Promise.withResolvers<void>()
    let queuedPerson: Promise<void> | undefined
    const racingSwitcher = createProactiveSoftCapSwitcher({
      settings: () => currentSettings,
      saveState: (patch) => {
        currentSettings = { ...currentSettings, ...patch }
      },
      rateLimits: () => ({
        cachedAccountUsage: () =>
          indexAccountUsageObservations(codexReading('a', 30), [
            { accountId: 'b', rateLimits: codexReading('b', 10) }
          ]),
        cachedUsageRevision: () => 1
      }),
      launchEnv: () => ({}),
      hostLaunchHome: async () => ({
        variable: 'CODEX_HOME',
        path: currentSettings.codexManagedAccounts?.[0]?.managedHomePath ?? ''
      }),
      canPrepare: () => queue.idle(),
      hasActiveStreamingTurn: () => false,
      select: (_provider, id, beforeCommit) =>
        queue.automaticSwitchIfIdle(async (stillIdle) => {
          queuedPerson = queue.person(async () => {})
          personArrived.resolve()
          await Promise.resolve()
          beforeCommit(stillIdle)
          return { activeAccountId: id }
        }),
      now: () => NOW
    })

    await expect(racingSwitcher.check('codex')).resolves.toEqual({ outcome: 'superseded' })
    await personArrived.promise
    await queuedPerson
    expect(currentSettings.activeCodexManagedAccountId).toBe('a')
  })

  it('reruns after an in-flight attempt is superseded by a settings change', async () => {
    const { settings } = await seedCodexAccounts(['a', 'b'])
    settings.softUsageCaps = { codex: { a: { sessionPercent: 30 } } }
    settings.pausedAccounts = { codex: ['b'] }
    let currentSettings: AccountSwitchSettings = settings
    const gate = Promise.withResolvers<void>()
    let firstHomeCall = true

    const switcher = createProactiveSoftCapSwitcher({
      settings: () => currentSettings,
      saveState: (patch) => {
        currentSettings = { ...currentSettings, ...patch }
      },
      rateLimits: () => ({
        cachedAccountUsage: () =>
          indexAccountUsageObservations(codexReading('a', 35), [
            { accountId: 'b', rateLimits: codexReading('b', 10) }
          ]),
        cachedUsageRevision: () => 1
      }),
      launchEnv: () => ({}),
      hostLaunchHome: async () => {
        if (firstHomeCall) {
          firstHomeCall = false
          await gate.promise
        }
        return {
          variable: 'CODEX_HOME',
          path: currentSettings.codexManagedAccounts?.[0]?.managedHomePath ?? ''
        }
      },
      canPrepare: () => true,
      hasActiveStreamingTurn: () => false,
      select: async (_provider, id, beforeCommit) => {
        beforeCommit(() => true)
        currentSettings = {
          ...currentSettings,
          activeCodexManagedAccountId: id,
          activeCodexManagedAccountIdsByRuntime: { host: id, wsl: {} }
        }
        return { activeAccountId: id }
      },
      now: () => NOW
    })

    // Start first check while b is paused (Wait: make b unpaused first then lower/change cap mid-flight so launchHome runs).
    currentSettings = { ...currentSettings, pausedAccounts: {} }
    const first = switcher.check('codex')
    // Mutate settings while first flight awaits hostLaunchHome, then trigger a follow-up check.
    currentSettings = {
      ...currentSettings,
      softUsageCaps: { codex: { a: { sessionPercent: 25 } } }
    }
    const second = switcher.check('codex')
    gate.resolve()

    await expect(first).resolves.toEqual({ outcome: 'superseded' })
    await expect(second).resolves.toMatchObject({ outcome: 'switched', fromId: 'a', toId: 'b' })
    expect(currentSettings.activeCodexManagedAccountId).toBe('b')
  })

  it('reports all-soft-capped without switching and respects manual-pick floors', async () => {
    const { settings } = await seedCodexAccounts(['a', 'b'])
    settings.softUsageCaps = {
      codex: { a: { sessionPercent: 30 }, b: { weeklyPercent: 50 } }
    }
    let currentSettings: AccountSwitchSettings = settings
    const select = vi.fn(async () => ({ activeAccountId: 'b' }))

    const switcher = createProactiveSoftCapSwitcher({
      settings: () => currentSettings,
      saveState: (patch) => {
        currentSettings = { ...currentSettings, ...patch }
      },
      rateLimits: () => ({
        cachedAccountUsage: () =>
          indexAccountUsageObservations(codexReading('a', 35), [
            { accountId: 'b', rateLimits: codexReading('b', 10, 50) }
          ]),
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
      now: () => NOW
    })

    await expect(switcher.check('codex')).resolves.toEqual({
      outcome: 'skipped',
      reason: 'all-soft-capped'
    })
    expect(select).not.toHaveBeenCalled()

    currentSettings = {
      ...currentSettings,
      softUsageCaps: { codex: { a: { sessionPercent: 30 } } },
      automaticAccountSwitchFloors: { codex: NOW }
    }
    await expect(switcher.check('codex')).resolves.toEqual({ outcome: 'before-floor' })
    expect(select).not.toHaveBeenCalled()
  })
})

describe('soft-cap manual-pick floor during Codex resume and target hold', () => {
  it('allows resuming on a manually picked account above its soft cap across refreshes until reset or another window crosses', async () => {
    const { settings } = await seedCodexAccounts(['a'])
    settings.softUsageCaps = { codex: { a: { sessionPercent: 30, weeklyPercent: 50 } } }
    settings.automaticAccountSwitchFloors = { codex: NOW }
    const observations = indexAccountUsageObservations(codexReading('a', 35, 10, NOW - 1_000), [])

    // Newer manual-pick floor overrides soft cap on selected account and suppresses already-capped session.
    expect(
      isCodexHostAccountBlocked({
        accountId: 'a',
        settings,
        observations,
        now: NOW
      })
    ).toBe(false)

    // Refreshed reading in the same session window stays allowed after manual pick.
    const sameWindowRefresh = indexAccountUsageObservations(
      codexReading('a', 35, 10, NOW + 1_000),
      []
    )
    expect(
      isCodexHostAccountBlocked({
        accountId: 'a',
        settings,
        observations: sameWindowRefresh,
        now: NOW + 2_000
      })
    ).toBe(false)

    // Crossing a different window (weekly) after the manual pick still enforces soft cap.
    const weeklyCrossed = indexAccountUsageObservations(codexReading('a', 35, 50, NOW + 3_000), [])
    expect(
      isCodexHostAccountBlocked({
        accountId: 'a',
        settings,
        observations: weeklyCrossed,
        now: NOW + 4_000
      })
    ).toBe(true)

    // Hard quota limit (100%) still blocks even under a newer manual-pick floor.
    const hardLimited = indexAccountUsageObservations(codexReading('a', 100, 10, NOW - 1_000), [])
    expect(
      isCodexHostAccountBlocked({
        accountId: 'a',
        settings,
        observations: hardLimited,
        now: NOW
      })
    ).toBe(true)
  })

  it('prefers advancing off a soft-capped Codex account on resume, but allows resuming on it when no uncapped account exists', async () => {
    const { root, settings } = await seedCodexAccounts(['a', 'b'])
    settings.codexShareHistoryAcrossAccounts = true
    settings.softUsageCaps = {
      codex: { a: { sessionPercent: 30 }, b: { sessionPercent: 30 } }
    }
    const homeA = settings.codexManagedAccounts[0]!.managedHomePath
    const homeB = settings.codexManagedAccounts[1]!.managedHomePath
    const systemHome = join(root, '.codex')
    const bothCapped = indexAccountUsageObservations(codexReading('a', 40, 10, NOW - 1_000), [
      { accountId: 'b', rateLimits: codexReading('b', 40, 10, NOW - 1_000) }
    ])

    // Both A and B are soft-capped: advance tries, finds no uncapped account, and resume still succeeds on A.
    const advanceNoOther = vi.fn(async () => false)
    await expect(
      resolveEligibleSelectedCodexTarget({
        sourceHome: homeA,
        transcriptPath: join(homeA, 'sessions', 't.jsonl'),
        systemHomePath: systemHome,
        canAdvance: true,
        getSettings: () => settings,
        resolveSelectedHome: () => homeA,
        observations: () => bothCapped,
        advanceBlockedSelection: advanceNoOther,
        now: () => NOW
      })
    ).resolves.toEqual({ selectedAccountCodexHome: homeA, targetHome: homeA, owner: 'a' })
    expect(advanceNoOther).toHaveBeenCalledTimes(1)

    // With shared history off and a soft-capped original account, hard-refusal checks still permit resume.
    settings.codexShareHistoryAcrossAccounts = false
    expect(
      isCodexHostHomeBlocked(homeA, systemHome, settings, bothCapped, NOW, undefined, true)
    ).toBe(false)
    expect(
      isCodexHostHomeBlocked(homeA, systemHome, settings, bothCapped, NOW, undefined, false)
    ).toBe(true)
    expect(() =>
      assertCodexAutomaticResumeOwnerEligible({
        launchCodexHomePath: homeA,
        systemCodexHomePath: systemHome,
        expectedSelectedAccountId: 'a',
        settings,
        observations: bothCapped,
        now: NOW
      })
    ).not.toThrow()

    // Paused accounts are still refused even when soft caps are ignored.
    const pausedSettings = { ...settings, pausedAccounts: { codex: ['a'] } }
    expect(
      isCodexHostHomeBlocked(homeA, systemHome, pausedSettings, bothCapped, NOW, undefined, true)
    ).toBe(true)

    // When B is uncapped and advance switches to B, resume advances to B.
    settings.codexShareHistoryAcrossAccounts = true
    let selectedHome = homeA
    const bUncapped = indexAccountUsageObservations(codexReading('a', 40, 10, NOW - 1_000), [
      { accountId: 'b', rateLimits: codexReading('b', 10, 10, NOW - 1_000) }
    ])
    await expect(
      resolveEligibleSelectedCodexTarget({
        sourceHome: homeA,
        transcriptPath: join(homeA, 'sessions', 't.jsonl'),
        systemHomePath: systemHome,
        canAdvance: true,
        getSettings: () => settings,
        resolveSelectedHome: () => selectedHome,
        observations: () => bUncapped,
        advanceBlockedSelection: async () => {
          settings.activeCodexManagedAccountId = 'b'
          settings.activeCodexManagedAccountIdsByRuntime = { host: 'b', wsl: {} }
          selectedHome = homeB
          return true
        },
        now: () => NOW
      })
    ).resolves.toEqual({ selectedAccountCodexHome: homeB, targetHome: homeB, owner: 'b' })

    // Hard 100% limit still refuses resume when no alternative exists.
    settings.activeCodexManagedAccountId = 'a'
    settings.activeCodexManagedAccountIdsByRuntime = { host: 'a', wsl: {} }
    const hardSpent = indexAccountUsageObservations(codexReading('a', 100, 10, NOW - 1_000), [])
    await expect(
      resolveEligibleSelectedCodexTarget({
        sourceHome: homeA,
        transcriptPath: join(homeA, 'sessions', 't.jsonl'),
        systemHomePath: systemHome,
        canAdvance: true,
        getSettings: () => settings,
        resolveSelectedHome: () => homeA,
        observations: () => hardSpent,
        advanceBlockedSelection: async () => false,
        now: () => NOW
      })
    ).rejects.toThrow()
    expect(() =>
      assertCodexAutomaticResumeOwnerEligible({
        launchCodexHomePath: homeA,
        systemCodexHomePath: systemHome,
        expectedSelectedAccountId: 'a',
        settings,
        observations: hardSpent,
        now: NOW
      })
    ).toThrow()
  })

  it('ignores soft-cap hold in switchTargetHold for manual overrides or disabled auto-switching while preserving hard holds', async () => {
    const { settings } = await seedCodexAccounts(['a', 'b'])
    settings.activeCodexManagedAccountId = 'b'
    settings.activeCodexManagedAccountIdsByRuntime = { host: 'b', wsl: {} }
    settings.softUsageCaps = { codex: { b: { sessionPercent: 30 } } }
    settings.automaticAccountSwitchFloors = { codex: NOW }
    let reading = codexReading('b', 30, 10, NOW - 1_000)
    let rev = 1

    const hold = switchTargetHold(
      'codex',
      () => settings,
      () => ({
        cachedAccountUsage: () => indexAccountUsageObservations(reading, []),
        cachedAntigravityAccounts: () => [],
        cachedUsageRevision: () => rev
      })
    )

    // Manual pick of b with newer floor can continue on b's remaining real quota.
    expect(hold('b', undefined, NOW)).toBeUndefined()

    // Automatic pick of b still respects soft cap hold.
    settings.activeCodexManagedAccountIdsByRuntime = {
      host: 'b',
      wsl: {},
      hostPick: { id: 'b', by: 'automatic' }
    }
    expect(hold('b', undefined, NOW)).toBe(NOW + 2 * HOUR)

    // Turning automatic switching off disables soft-cap hold even for automatic pick.
    settings.automaticAccountSwitching = false
    expect(hold('b', undefined, NOW)).toBeUndefined()

    // Hard 100% limit still holds regardless of manual override or auto-switching setting.
    reading = codexReading('b', 100, 10, NOW - 1_000)
    rev += 1
    expect(hold('b', undefined, NOW)).toBe(NOW + 2 * HOUR)
  })

  it('resolves the selected Claude profile home rather than personal ~/.claude so personal API keys do not block subscription profiles', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-soft-cap-claude-home-'))
    cleanupDirs.push(root)
    const systemHome = join(root, '.claude')
    const profileHome = join(root, 'profiles', 'claude-1')
    await mkdir(systemHome, { recursive: true })
    await mkdir(profileHome, { recursive: true })
    await writeFile(
      join(systemHome, 'settings.json'),
      JSON.stringify({ env: { ANTHROPIC_API_KEY: 'sk-ant-personal' } }),
      'utf8'
    )
    await writeFile(
      join(profileHome, '.claude.json'),
      JSON.stringify({ oauthAccount: { emailAddress: 'sub@example.test', accountUuid: 'u-1' } }),
      'utf8'
    )
    await writeFile(join(profileHome, 'settings.json'), JSON.stringify({ env: {} }), 'utf8')

    const settings = getDefaultSettings(root)
    settings.activeClaudeManagedAccountId = 'claude-1'
    settings.activeClaudeManagedAccountIdsByRuntime = { host: 'claude-1', wsl: {} }
    settings.claudeManagedAccounts = [
      {
        id: 'claude-1',
        email: 'sub@example.test',
        managedAuthPath: profileHome,
        managedAuthRuntime: 'host',
        wslDistro: null,
        authMethod: 'subscription-oauth',
        createdAt: NOW - HOUR,
        updatedAt: NOW - HOUR,
        lastAuthenticatedAt: NOW - HOUR
      }
    ]
    const router = {
      userHome: root,
      accountHome: (id: string) => join(root, 'profiles', id),
      systemDefaultHome: () => systemHome,
      systemDefaultLoginAsync: async () => ({
        email: 'sub@example.test',
        organizationUuid: null,
        organizationName: null
      })
    }
    const resolved = await resolveProviderHostHome(
      'claude',
      { getSettings: () => settings },
      { router },
      { resolveSelectedHostAccountCodexHomePathForResumeAsync: async () => null }
    )
    expect(resolved).toEqual({ variable: 'CLAUDE_CONFIG_DIR', path: profileHome })
    await expect(hasClaudeNonSubscriptionSettingsEnv(profileHome)).resolves.toBe(false)

    // When the profile has no own login and matches system default, it falls back to systemHome.
    await rm(join(profileHome, '.claude.json'))
    const covered = await resolveProviderHostHome(
      'claude',
      { getSettings: () => settings },
      { router },
      { resolveSelectedHostAccountCodexHomePathForResumeAsync: async () => null }
    )
    expect(covered).toEqual({ variable: 'CLAUDE_CONFIG_DIR', path: systemHome })
    await expect(hasClaudeNonSubscriptionSettingsEnv(systemHome)).resolves.toBe(true)
  })

  it('treats open journal turns (hasDirectActivity) as active turns and triggers proactive check on turn completion', async () => {
    const sessions = new Map<string, { child: { phase: 'ready' | 'starting' } | null }>([
      ['codex-1', { child: { phase: 'ready' } }]
    ])
    let directActive = true
    const emptyStarts: readonly string[] = []
    const runtimeState = {
      hasDeliveryWork: () => false,
      hasDirectActivity: (id: string) => id === 'codex-1' && directActive,
      hasPendingIngress: () => false,
      startFlights: { startingSessionIds: () => emptyStarts }
    }
    const getProvider = (id: string) => (id === 'codex-1' ? 'codex' : undefined)

    // After Codex turn/start clears delivery work, open work.activeTurn keeps directActive true.
    expect(hasActiveTurnForProvider('codex', { runtimeState, sessions, getProvider })).toBe(true)
    expect(hasActiveTurnForProvider('claude', { runtimeState, sessions, getProvider })).toBe(false)

    directActive = false
    expect(hasActiveTurnForProvider('codex', { runtimeState, sessions, getProvider })).toBe(false)

    // Turn completion schedules proactive soft-cap switching via rateLimitsSource.checkProactiveSoftCapSwitch.
    const checkedProviders: string[] = []
    const recovery = createAccountRecoveryDeps(
      () => ({}),
      () => null,
      undefined,
      {
        rateLimitsSource: {
          usageRateLimits: () => null,
          onRateLimits: new Set(),
          checkProactiveSoftCapSwitch: async (provider) => {
            checkedProviders.push(provider)
          }
        }
      }
    )
    recovery.noteTurnSucceeded(
      {
        provider: 'codex',
        launchedAccount: {
          route: 'managed',
          accountId: 'a',
          fence: 1,
          accountHome: { variable: 'CODEX_HOME', path: join(tmpdir(), 'codex-a') }
        },
        location: { wslDistro: null }
      },
      NOW
    )
    recovery.noteTurnSucceeded(
      {
        provider: 'antigravity',
        launchedAccount: undefined,
        location: { wslDistro: null }
      },
      NOW
    )
    await Promise.resolve()
    expect(checkedProviders).toEqual(['codex', 'antigravity'])
  })

  it('keeps a manually picked soft-capped account selected across subsequent refreshes until reset or another window crosses its cap', async () => {
    const { settings } = await seedCodexAccounts(['a', 'b'])
    const homeA = settings.codexManagedAccounts[0]!.managedHomePath!
    let currentNow = NOW
    settings.softUsageCaps = { codex: { a: { sessionPercent: 30, weeklyPercent: 50 } } }
    settings.automaticAccountSwitchFloors = { codex: NOW }
    let reading = codexReading('a', 40, 10, NOW - 1_000)
    let rev = 1

    const select = vi.fn(
      async (
        _provider: 'claude' | 'codex',
        id: string,
        beforeCommit: (s: () => boolean) => void
      ) => {
        beforeCommit(() => true)
        settings.activeCodexManagedAccountId = id
        settings.activeCodexManagedAccountIdsByRuntime = {
          host: id,
          wsl: {},
          hostPick: { id, by: 'automatic' }
        }
        return { activeAccountId: id }
      }
    )

    const switcher = createProactiveSoftCapSwitcher({
      settings: () => settings,
      saveState: () => {},
      rateLimits: () => ({
        cachedAccountUsage: () =>
          indexAccountUsageObservations(reading, [
            { accountId: 'b', rateLimits: codexReading('b', 10, 10, currentNow - 1_000) }
          ]),
        cachedUsageRevision: () => rev
      }),
      launchEnv: () => ({}),
      hostLaunchHome: async () => ({ variable: 'CODEX_HOME', path: homeA }),
      canPrepare: () => true,
      hasActiveStreamingTurn: () => false,
      select,
      now: () => currentNow
    })

    // Pre-floor reading captures the already-capped session window without switching.
    await expect(switcher.check('codex')).resolves.toEqual({ outcome: 'before-floor' })

    // Forced post-pick usage refresh arrives with newer updatedAt > floor, same session window at 40%.
    currentNow = NOW + 2_000
    reading = codexReading('a', 40, 10, NOW + 1_500)
    rev += 1
    await expect(switcher.check('codex')).resolves.toEqual({ outcome: 'under-cap' })
    expect(settings.activeCodexManagedAccountId).toBe('a')
    expect(select).not.toHaveBeenCalled()

    // Codex resume eligibility and switchTargetHold also respect the suppressed session window post-refresh.
    const refreshedObs = indexAccountUsageObservations(reading, [])
    expect(
      isCodexHostAccountBlocked({
        accountId: 'a',
        settings,
        observations: refreshedObs,
        now: currentNow
      })
    ).toBe(false)
    const hold = switchTargetHold(
      'codex',
      () => settings,
      () => ({
        cachedAccountUsage: () => refreshedObs,
        cachedAntigravityAccounts: () => [],
        cachedUsageRevision: () => rev
      })
    )
    expect(hold('a', undefined, currentNow)).toBeUndefined()

    // Weekly window crossing its 50% cap after the manual pick MUST trigger a proactive switch.
    currentNow = NOW + 10_000
    reading = codexReading('a', 40, 50, NOW + 9_500)
    rev += 1
    await expect(switcher.check('codex')).resolves.toMatchObject({
      outcome: 'switched',
      fromId: 'a',
      toId: 'b'
    })
    expect(settings.activeCodexManagedAccountId).toBe('b')

    // Cold-cache manual pick (no cached reading at pick time) captures initial refresh,
    // keeps A across that window, and switches once the window resets and crosses 30% again.
    settings.activeCodexManagedAccountId = 'a'
    settings.activeCodexManagedAccountIdsByRuntime = {
      host: 'a',
      wsl: {},
      hostPick: { id: 'a', by: 'person' }
    }
    const secondFloor = NOW + 20_000
    settings.automaticAccountSwitchFloors = { codex: secondFloor }
    manualSoftCapOverrides.noteManualPick({
      provider: 'codex',
      accountId: 'a',
      floor: secondFloor,
      cap: { sessionPercent: 30, weeklyPercent: 50 },
      reading: null,
      now: secondFloor
    })
    currentNow = secondFloor + 1_000
    reading = codexReading('a', 40, 10, secondFloor + 500)
    rev += 1
    await expect(switcher.check('codex')).resolves.toEqual({ outcome: 'under-cap' })
    expect(settings.activeCodexManagedAccountId).toBe('a')

    // After the original 5h session window resets (resetsAt = NOW + 2h), crossing 30% again switches to B.
    const afterReset = NOW + 2 * HOUR + 5_000
    currentNow = afterReset
    reading = {
      ...codexReading('a', 35, 10, afterReset - 500),
      session: {
        usedPercent: 35,
        windowMinutes: 300,
        resetsAt: afterReset + 5 * HOUR,
        resetDescription: null
      }
    }
    rev += 1
    await expect(switcher.check('codex')).resolves.toMatchObject({
      outcome: 'switched',
      fromId: 'a',
      toId: 'b'
    })
    expect(settings.activeCodexManagedAccountId).toBe('b')
  })
})
