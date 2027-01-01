import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { indexAccountUsageObservations } from '../../../shared/agent-usage/rate-limits/account-usage-observations'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import { installClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { ClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-router'
import { claudeStateFile } from '../../claude-accounts/sign-in/claude-account-folder'
import { agentSessionRecordFixture } from '../../native-chat/testing/agent-session-record-test-fixture'
import { withSignOutVerdict } from '../../rate-limits/service/service-result-policy'
import {
  activeCooldownKeys,
  clearFallbackCooldownsAfterReadings
} from '../../../shared/settings/account-fallback-cooldowns'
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

it('with resets-first, picks the eligible account whose week resets soonest, whatever the list order', async () => {
  await withClaudeAccounts(
    ['active', 'late', 'soon', 'small', 'low'],
    ['active', 'late', 'soon', 'small', 'low'],
    async ({ homeOf, settings }) => {
      settings.automaticAccountSwitchStrategy = 'resets-first'
      const window = (usedPercent: number, resetHours: number, windowMinutes: number) => ({
        usedPercent,
        windowMinutes,
        resetsAt: NOW + resetHours * HOUR,
        resetDescription: null
      })
      type Week = { used: number; resets: number; fable?: [number, number]; plan?: string }
      const pick = (weeks: Record<string, Week>, updatedAt = NOW, model?: string) =>
        selectNextHostAccount({
          provider: 'claude',
          settings,
          observations: indexAccountUsageObservations(
            null,
            Object.entries(weeks).map(([accountId, week]) => ({
              accountId,
              rateLimits: {
                ...sessionReading(accountId, 0, 4, updatedAt),
                weekly: window(week.used, week.resets, 10_080),
                fableWeekly: week.fable ? window(week.fable[0], week.fable[1], 10_080) : null,
                planType: week.plan ?? 'max_20x'
              }
            }))
          ),
          cooldowns: undefined,
          launchEnv: {},
          activeAccount: { id: 'active', home: homeOf('active') },
          affectedChats: [
            { accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: homeOf('active') }, model }
          ],
          skipHistoryCheck: true,
          now: NOW
        })

      const late = { used: 0, resets: 150 }
      const soon = { used: 40, resets: 60 }
      await expect(pick({ late, soon })).resolves.toMatchObject({ id: 'soon' })
      // Idle accounts are rarely re-read, so an old reading must still rank them.
      await expect(pick({ late, soon }, NOW - 10 * HOUR)).resolves.toMatchObject({ id: 'soon' })
      // Under 20% left it would stop the chat again, so it waits however soon it resets.
      const low = { used: 85, resets: 10 }
      await expect(pick({ late, low })).resolves.toMatchObject({ id: 'late' })
      // About to be full again: nothing left to rush.
      await expect(pick({ late, soon: { used: 40, resets: 0.5 } })).resolves.toMatchObject({
        id: 'late'
      })
      // Within a day the bigger plan goes first; beyond it the earlier week does.
      const small = (resets: number) => ({ used: 0, resets, plan: 'max_5x' })
      await expect(pick({ soon, small: small(40) })).resolves.toMatchObject({ id: 'soon' })
      await expect(pick({ soon, small: small(30) })).resolves.toMatchObject({ id: 'small' })
      // Fable's own week counts only for a chat that spends it.
      const fable: Week = { used: 0, resets: 150, fable: [70, 20] }
      await expect(pick({ soon, late: fable }, NOW, 'claude-sonnet-5')).resolves.toMatchObject({
        id: 'soon'
      })
      await expect(pick({ soon, late: fable }, NOW, 'claude-fable-5')).resolves.toMatchObject({
        id: 'late'
      })
      // A chat that reported no model may be spending it.
      await expect(pick({ soon, late: fable })).resolves.toMatchObject({ id: 'late' })
      // A signed-out account can't take over, so its earlier reset must not split the other two.
      await rm(join(homeOf('low'), '.credentials.json'))
      await expect(
        pick({ low: { used: 0, resets: 30 }, small: small(50), soon: { used: 0, resets: 60 } })
      ).resolves.toMatchObject({ id: 'soon' })
    }
  )
})
