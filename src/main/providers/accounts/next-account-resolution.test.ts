import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import {
  demandReadingShowsRoom,
  evaluatePayerDemand
} from '#shared/agent-accounts/next-account-in-order'
import { indexAccountUsageObservations } from '../../../shared/agent-usage/rate-limits/account-usage-observations'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import { installClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { ClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-router'
import { claudeStateFile } from '../../claude-accounts/sign-in/claude-account-folder'
import { agentSessionRecordFixture } from '../../native-chat/testing/agent-session-record-test-fixture'
import { withSignOutVerdict } from '../../rate-limits/service/service-result-policy'
import { switchTargetHold } from '../../runtime/agent-session/installation/switch-target-hold'
import {
  activeCooldownKeys,
  clearFallbackCooldownsAfterReadings,
  showsRoomAfter
} from '../../../shared/settings/account-fallback-cooldowns'
import * as claudeCredentials from '../../rate-limits/providers/claude/claude-oauth-credentials'
import { recoverySubject } from './automatic-switch-adapter'
import { resolveNextHostAccount, selectNextHostAccount } from './next-account-resolution'

const NOW = 1_800_000_000_000
const HOUR = 60 * 60_000

function sessionReading(
  accountId: string | null,
  usedPercent: number,
  resetHours: number,
  updatedAt = NOW
): ProviderRateLimits {
  return {
    provider: 'claude',
    updatedAt,
    status: 'ok',
    error: null,
    session: {
      usedPercent,
      resetsAt: NOW + resetHours * HOUR,
      windowMinutes: 300,
      resetDescription: null
    },
    weekly: null,
    usageMetadata: { readingAccount: { accountId, runtime: 'host', wslDistro: null } }
  }
}

async function withClaudeAccounts(
  ids: readonly string[],
  order: readonly string[],
  run: (input: {
    homeOf: (id: string) => string
    systemHome: string
    transcriptPath: string
    settings: ReturnType<typeof getDefaultSettings>
  }) => Promise<void>
) {
  const root = await mkdtemp(join(tmpdir(), 'orca-resolver-'))
  const settings = getDefaultSettings(root)
  settings.claudeManagedAccounts = ids.map((id) => ({
    id,
    email: `${id}@example.test`,
    authMethod: 'subscription-oauth',
    managedAuthPath: '',
    createdAt: NOW,
    lastAuthenticatedAt: NOW,
    updatedAt: NOW
  }))
  settings.providerAccountOrder = { claude: [...order] }
  const router = new ClaudeProfileRouter({
    getSettings: () => settings,
    dataRoot: root,
    userHome: root,
    env: {}
  })
  const systemHome = router.systemDefaultHome()
  const projects = join(systemHome, 'projects')
  const transcriptPath = join(projects, 'fixture.jsonl')
  try {
    await mkdir(projects, { recursive: true })
    await writeFile(transcriptPath, '{}\n')
    for (const id of ids) {
      const loginHome = id === 'covered' ? systemHome : router.accountHome(id)
      await mkdir(loginHome, { recursive: true })
      await writeFile(
        claudeStateFile(loginHome, root),
        JSON.stringify({ oauthAccount: { emailAddress: `${id}@example.test` } })
      )
      await writeFile(
        join(loginHome, '.credentials.json'),
        JSON.stringify({ claudeAiOauth: { accessToken: 'fixture-only' } })
      )
      if (loginHome !== systemHome) {
        await symlink(projects, join(loginHome, 'projects'), 'junction')
      }
    }
    installClaudeProfileRouter(router)
    await run({
      homeOf: (id) => (id === 'covered' ? systemHome : router.accountHome(id)),
      systemHome,
      transcriptPath,
      settings
    })
  } finally {
    installClaudeProfileRouter(undefined)
    await rm(root, { recursive: true, force: true })
  }
}

it('picks the ordinary Claude account when Fable was selected for only the stopped turn', async () => {
  const ids = ['a', 'b', 'c']
  await withClaudeAccounts(ids, ids, async ({ homeOf, settings }) => {
    const record = agentSessionRecordFixture({
      sessionId: 'turn-model',
      accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: homeOf('a') }
    })
    const login = vi.spyOn(claudeCredentials, 'readClaudeOAuthCredentials')
    try {
      const result = await resolveNextHostAccount({
        provider: 'claude',
        settings,
        observations: indexAccountUsageObservations(null, [
          { accountId: 'b', rateLimits: sessionReading('b', 10, 2) }
        ]),
        cooldowns: { 'v1:m:b:c.fableWeekly': NOW + HOUR },
        launchEnv: {},
        activeAccount: { id: 'a', home: homeOf('a') },
        affectedChats: [
          recoverySubject({
            id: record.sessionId,
            record,
            home: record.accountHome,
            cut: { chain: 0, turnItemId: 'turn', turnEndedAt: NOW - 1000, model: 'claude-fable-5' }
          })
        ],
        skipHistoryCheck: true,
        now: NOW
      })
      expect(result).toEqual({ candidate: { id: 'b', label: 'b@example.test' } })
      expect(login).toHaveBeenCalledTimes(1)
      expect(login).toHaveBeenCalledWith(
        expect.objectContaining({ credentialsFileConfigDir: homeOf('b') })
      )
    } finally {
      login.mockRestore()
    }
  })
})

it('selects later accounts in order wrapping around, honors cooldowns and fresh vetoes, and admits unknown destinations', async () => {
  await withClaudeAccounts(
    ['a', 'b', 'c'],
    ['a', 'b', 'c'],
    async ({ homeOf, transcriptPath, settings }) => {
      const affected = [
        {
          record: agentSessionRecordFixture({
            sessionId: 'cut-chat',
            accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: homeOf('b') }
          }),
          transcriptPath
        }
      ]
      // Starting on b picks c before wrapping to a, even with no usage observations (unknown is eligible).
      await expect(
        selectNextHostAccount({
          provider: 'claude',
          settings,
          observations: undefined,
          cooldowns: undefined,
          launchEnv: {},
          activeAccount: { id: 'b', home: homeOf('b') },
          affectedChats: affected,
          now: NOW
        })
      ).resolves.toMatchObject({ id: 'c' })

      // Cooldown on c wraps to a.
      await expect(
        selectNextHostAccount({
          provider: 'claude',
          settings,
          observations: undefined,
          cooldowns: { c: NOW + HOUR },
          launchEnv: {},
          activeAccount: { id: 'b', home: homeOf('b') },
          affectedChats: affected,
          now: NOW
        })
      ).resolves.toMatchObject({ id: 'a' })

      // Fresh spent reading vetoes c and falls through to unknown a; stale spent reading does not veto c.
      const freshSpentC = indexAccountUsageObservations(null, [
        { accountId: 'c', rateLimits: sessionReading('c', 100, 2, NOW) }
      ])
      await expect(
        selectNextHostAccount({
          provider: 'claude',
          settings,
          observations: freshSpentC,
          cooldowns: undefined,
          launchEnv: {},
          activeAccount: { id: 'b', home: homeOf('b') },
          affectedChats: affected,
          now: NOW
        })
      ).resolves.toMatchObject({ id: 'a' })

      const pickFromB = (
        observations: Parameters<typeof selectNextHostAccount>[0]['observations'],
        cooldowns?: Record<string, number>
      ) =>
        selectNextHostAccount({
          provider: 'claude',
          settings,
          observations,
          cooldowns,
          launchEnv: {},
          activeAccount: { id: 'b', home: homeOf('b') },
          affectedChats: affected,
          now: NOW
        })
      // Usage only falls at a reset: an old reading still vetoes until its spent window resets...
      const staleSpentC = (resetHours: number) =>
        indexAccountUsageObservations(null, [
          {
            accountId: 'c',
            rateLimits: sessionReading('c', 100, resetHours, NOW - 10 * HOUR)
          }
        ])
      const c = settings.claudeManagedAccounts!.find((account) => account.id === 'c')!
      c.lastAuthenticatedAt = NOW - 20 * HOUR
      await expect(pickFromB(staleSpentC(2))).resolves.toMatchObject({ id: 'a' })
      // A spent weekly window with no reset beside it does not hide the session's known reset.
      const unknownWeekly = sessionReading('c', 100, 2, NOW - 10 * HOUR)
      unknownWeekly.weekly = {
        usedPercent: 100,
        resetsAt: null,
        windowMinutes: 10080,
        resetDescription: null
      }
      await expect(
        pickFromB(
          indexAccountUsageObservations(null, [{ accountId: 'c', rateLimits: unknownWeekly }])
        )
      ).resolves.toMatchObject({ id: 'a' })
      // ...and not after it, or once the account signed in again since the reading.
      await expect(pickFromB(staleSpentC(-1))).resolves.toMatchObject({ id: 'c' })
      c.lastAuthenticatedAt = NOW
      await expect(pickFromB(staleSpentC(2))).resolves.toMatchObject({ id: 'c' })

      // A later account known to have room beats an earlier unknown or stale one.
      const roomOnA = (updatedAt: number) =>
        indexAccountUsageObservations(null, [
          { accountId: 'a', rateLimits: sessionReading('a', 40, 2, updatedAt) }
        ])
      await expect(pickFromB(roomOnA(NOW))).resolves.toMatchObject({ id: 'a' })
      await expect(pickFromB(roomOnA(NOW - 10 * HOUR))).resolves.toMatchObject({ id: 'c' })

      const until = NOW + 4 * HOUR
      const room = indexAccountUsageObservations(null, [
        { accountId: 'c', rateLimits: sessionReading('c', 0, 2, NOW) }
      ])
      settings.accountFallbackCooldowns = { claude: { c: until } }
      await expect(pickFromB(room, { c: until })).resolves.toMatchObject({ id: 'c' })
      settings.accountFallbackCooldowns = undefined
      await expect(pickFromB(room, { c: until })).resolves.toMatchObject({ id: 'a' })
      settings.accountCooldowns = settings.accountFallbackCooldowns = { claude: { c: until } }
      expect([
        activeCooldownKeys(settings, 'claude', room, NOW),
        clearFallbackCooldownsAfterReadings(settings, 'claude', room, NOW)?.accountCooldowns
      ]).toEqual([[], { claude: {} }])
    }
  )
})

it('walks the displayed newest-first order when no account order was saved', async () => {
  await withClaudeAccounts(['a', 'b', 'c'], [], async ({ homeOf, transcriptPath, settings }) => {
    settings.claudeManagedAccounts = settings.claudeManagedAccounts.map((account, index) => ({
      ...account,
      updatedAt: NOW + index
    }))
    // The list shows c, b, a; starting on b the next account is a, not the next-added c.
    await expect(
      selectNextHostAccount({
        provider: 'claude',
        settings,
        observations: undefined,
        cooldowns: undefined,
        launchEnv: {},
        activeAccount: { id: 'b', home: homeOf('b') },
        affectedChats: [
          {
            record: agentSessionRecordFixture({
              sessionId: 'cut-chat',
              accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: homeOf('b') }
            }),
            transcriptPath
          }
        ],
        now: NOW
      })
    ).resolves.toMatchObject({ id: 'a' })
  })
})

it('never picks a signed-out account, however old the sign-in verdict, until it signs in again', async () => {
  await withClaudeAccounts(
    ['a', 'b', 'c'],
    ['a', 'b', 'c'],
    async ({ homeOf, transcriptPath, settings }) => {
      const signedOutC: ProviderRateLimits = {
        provider: 'claude',
        updatedAt: NOW - 10 * HOUR,
        status: 'error',
        error: 'Sign in again to use this account.',
        session: null,
        weekly: null,
        usageMetadata: {
          failureKind: 'missing-credentials',
          attemptedAccount: { accountId: 'c', runtime: 'host', wslDistro: null }
        }
      }
      const signedInAt = (at: number) =>
        settings.claudeManagedAccounts.map((account) =>
          account.id === 'c' ? { ...account, lastAuthenticatedAt: at } : account
        )
      const pick = (accounts = signedInAt(NOW - 20 * HOUR), observed = signedOutC) =>
        selectNextHostAccount({
          provider: 'claude',
          settings: { ...settings, claudeManagedAccounts: accounts },
          observations: indexAccountUsageObservations(null, [
            { accountId: 'c', rateLimits: observed }
          ]),
          cooldowns: undefined,
          launchEnv: {},
          activeAccount: { id: 'b', home: homeOf('b') },
          affectedChats: [
            {
              record: agentSessionRecordFixture({
                sessionId: 'cut-signed-out',
                accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: homeOf('b') }
              }),
              transcriptPath
            }
          ],
          now: NOW
        })

      await expect(pick()).resolves.toMatchObject({ id: 'a' })
      // Signing c in again after that verdict makes it eligible.
      await expect(pick(signedInAt(NOW - HOUR))).resolves.toMatchObject({ id: 'c' })

      // A later network error keeps the sign-out until c signs in again.
      const networkError: ProviderRateLimits = {
        ...signedOutC,
        updatedAt: NOW - HOUR,
        error: 'Claude usage is unavailable.',
        usageMetadata: {
          failureKind: 'network',
          attemptedAccount: signedOutC.usageMetadata?.attemptedAccount
        }
      }
      const kept = withSignOutVerdict(networkError, networkError, signedOutC)
      await expect(pick(undefined, kept)).resolves.toMatchObject({ id: 'a' })
      await expect(pick(signedInAt(NOW - 5 * HOUR), kept)).resolves.toMatchObject({ id: 'c' })

      // Claude refuses the plan of a working login: skipped until a later reading.
      const noPlan: ProviderRateLimits = {
        ...signedOutC,
        usageMetadata: { ...signedOutC.usageMetadata, failureKind: 'no-subscription' }
      }
      await expect(pick(undefined, noPlan)).resolves.toMatchObject({ id: 'a' })
      await expect(pick(undefined, sessionReading('c', 10, 4))).resolves.toMatchObject({ id: 'c' })

      // A login whose access and refresh tokens are both past their stored expiry can't renew.
      await writeFile(
        join(homeOf('a'), '.credentials.json'),
        JSON.stringify({
          claudeAiOauth: {
            accessToken: 'fixture-only',
            expiresAt: 1,
            refreshToken: 'fixture-only',
            refreshTokenExpiresAt: 1
          }
        })
      )
      await expect(pick()).resolves.toBeUndefined()
      await writeFile(
        join(homeOf('a'), '.credentials.json'),
        JSON.stringify({
          claudeAiOauth: { refreshToken: 'fixture-only', refreshTokenExpiresAt: 1 }
        })
      )
      await expect(pick()).resolves.toBeUndefined()
    }
  )
})

it('renews the shared System default mark for a covered login', async () => {
  await withClaudeAccounts(
    ['covered', 'next'],
    ['covered', 'next'],
    async ({ systemHome, settings }) => {
      const renewedPick = resolveNextHostAccount({
        provider: 'claude',
        settings,
        observations: indexAccountUsageObservations(sessionReading(null, 12, 4), []),
        cooldowns: { 'v1:s:c.5h': NOW + HOUR, 'v1:m:next:c.5h': NOW + HOUR },
        launchEnv: {},
        activeAccount: { id: 'next', home: join(systemHome, '..', 'next') },
        affectedChats: [],
        skipHistoryCheck: true,
        recordsRenewed: true,
        now: NOW
      })
      const covered = { candidate: { id: 'covered' }, renewed: ['v1:s:c.5h'] }
      await expect(renewedPick).resolves.toMatchObject(covered)
    }
  )
})

it('vetoes Claude kept-error spent readings and never treats hydrated as room', async () => {
  const claudeDemand = { provider: 'claude' as const, scope: 'ordinary' as const }
  const codexDemand = { provider: 'codex' as const, scope: 'all' as const }
  const staleMs = 30 * 60_000
  const claudeKeptError: ProviderRateLimits = {
    ...sessionReading('c', 100, 3, NOW - 2 * HOUR),
    status: 'error',
    error: 'Network failed',
    usageMetadata: {
      readingAccount: { accountId: 'c', runtime: 'host', wslDistro: null },
      failureKind: 'network'
    }
  }

  expect(
    evaluatePayerDemand(claudeDemand, claudeKeptError, NOW, {
      auth: { lastAuthenticatedAt: NOW - 5 * HOUR },
      staleMs
    })
  ).toEqual({ status: 'spent', freesAt: NOW + 3 * HOUR, knownResetAt: NOW + 3 * HOUR })

  // Re-authentication after the kept error clears both the veto and knownResetAt.
  expect(
    evaluatePayerDemand(claudeDemand, claudeKeptError, NOW, {
      auth: { lastAuthenticatedAt: NOW - HOUR },
      staleMs
    })
  ).toEqual({ status: 'unknown' })

  // A login-refused Claude error does not emit a quota veto.
  const signedOutError: ProviderRateLimits = {
    ...claudeKeptError,
    usageMetadata: { ...claudeKeptError.usageMetadata, signedOutAt: NOW - 2 * HOUR }
  }
  expect(
    evaluatePayerDemand(claudeDemand, signedOutError, NOW, {
      auth: { lastAuthenticatedAt: NOW - 5 * HOUR },
      staleMs
    })
  ).toEqual({ status: 'unknown' })

  // Kept-error veto is strictly scoped to Claude; Codex error readings stay unknown.
  const codexError: ProviderRateLimits = { ...claudeKeptError, provider: 'codex' }
  expect(
    evaluatePayerDemand(codexDemand, codexError, NOW, {
      auth: { lastAuthenticatedAt: NOW - 5 * HOUR },
      staleMs
    })
  ).toEqual({ status: 'unknown' })

  // Hydrated readings never claim room, even when young, but still veto when spent.
  const hydratedRoom: ProviderRateLimits = {
    ...sessionReading('c', 25, 3, NOW - 60_000),
    usageMetadata: {
      readingAccount: { accountId: 'c', runtime: 'host', wslDistro: null },
      hydrated: true
    }
  }
  expect(
    evaluatePayerDemand(claudeDemand, hydratedRoom, NOW, {
      auth: { lastAuthenticatedAt: NOW - 5 * HOUR },
      staleMs
    })
  ).toEqual({ status: 'unknown' })
  expect(demandReadingShowsRoom(hydratedRoom, claudeDemand, NOW)).toBe(false)
  expect(showsRoomAfter(hydratedRoom, NOW - HOUR, NOW)).toBe(false)

  const hydratedSpent: ProviderRateLimits = {
    ...sessionReading('c', 100, 3, NOW - 2 * HOUR),
    usageMetadata: {
      readingAccount: { accountId: 'c', runtime: 'host', wslDistro: null },
      hydrated: true
    }
  }
  expect(
    evaluatePayerDemand(claudeDemand, hydratedSpent, NOW, {
      auth: { lastAuthenticatedAt: NOW - 5 * HOUR },
      staleMs
    })
  ).toEqual({ status: 'spent', freesAt: NOW + 3 * HOUR, knownResetAt: NOW + 3 * HOUR })
  // Hydrated readings omit extraUsage, so allowOverage callers (switchTargetHold) must not hold.
  expect(
    evaluatePayerDemand(claudeDemand, hydratedSpent, NOW, {
      allowOverage: true,
      auth: { lastAuthenticatedAt: NOW - 5 * HOUR },
      staleMs
    })
  ).toEqual({ status: 'unknown' })

  await withClaudeAccounts(['a', 'b', 'c'], ['a', 'b', 'c'], async ({ homeOf, settings }) => {
    for (const account of settings.claudeManagedAccounts) {
      account.lastAuthenticatedAt = NOW - 5 * HOUR
    }
    const resolved = await resolveNextHostAccount({
      provider: 'claude',
      settings,
      observations: indexAccountUsageObservations(null, [
        { accountId: 'c', rateLimits: hydratedRoom }
      ]),
      cooldowns: undefined,
      launchEnv: {},
      activeAccount: { id: 'b', home: homeOf('b') },
      affectedChats: [],
      skipHistoryCheck: true,
      now: NOW
    })
    expect(resolved).toMatchObject({ candidate: { id: 'c' } })
    expect('unread' in resolved ? [...(resolved.unread ?? [])] : []).toContain('c')

    // Young non-spent hydrated candidate blocked by cooldown still enters unread; spent does not.
    const hydratedSpentA: ProviderRateLimits = {
      ...sessionReading('a', 100, 3, NOW - 60_000),
      usageMetadata: {
        readingAccount: { accountId: 'a', runtime: 'host', wslDistro: null },
        hydrated: true
      }
    }
    const cooledDown = await resolveNextHostAccount({
      provider: 'claude',
      settings,
      observations: indexAccountUsageObservations(null, [
        { accountId: 'a', rateLimits: hydratedSpentA },
        { accountId: 'c', rateLimits: hydratedRoom }
      ]),
      cooldowns: { 'v1:m:c:c.5h': NOW + HOUR },
      launchEnv: {},
      activeAccount: { id: 'b', home: homeOf('b') },
      affectedChats: [],
      skipHistoryCheck: true,
      now: NOW
    })
    expect(cooledDown).toMatchObject({ reason: 'all-cooling-down' })
    expect('unread' in cooledDown ? [...(cooledDown.unread ?? [])] : []).toEqual(['c'])

    const hold = switchTargetHold(
      'claude',
      () => ({ claudeManagedAccounts: settings.claudeManagedAccounts }),
      () => ({
        cachedUsageRevision: () => 1,
        cachedAntigravityAccounts: () => [],
        cachedAccountUsage: () =>
          indexAccountUsageObservations(null, [{ accountId: 'a', rateLimits: hydratedSpentA }])
      })
    )
    expect(hold('a', undefined, NOW)).toBeUndefined()
  })
})
