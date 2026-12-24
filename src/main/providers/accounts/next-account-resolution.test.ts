import { mkdtempSync, rmSync } from 'node:fs'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { indexAccountUsageObservations } from '../../../shared/agent-usage/rate-limits/account-usage-observations'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { evaluatePayerDemand } from '../../../shared/agent-accounts/next-account-in-order'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import { installClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { ClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-router'
import { claudeStateFile } from '../../claude-accounts/sign-in/claude-account-folder'
import {
  createCodexAccountRecord,
  createManagedAuth,
  encodeJwtPart
} from '../../codex-accounts/runtime-home/runtime-home-service-test-harness'
import { agentSessionRecordFixture } from '../../native-chat/testing/agent-session-record-test-fixture'
import { withSignOutVerdict } from '../../rate-limits/service/service-result-policy'
import {
  activeCooldownKeys,
  clearFallbackCooldownsAfterReadings,
  createProviderRecoveryCheck,
  roomReadingAt
} from '../../../shared/settings/account-fallback-cooldowns'
import {
  hostCooldownAccountKey,
  resolveNextHostAccount,
  selectNextHostAccount
} from './next-account-resolution'

const NOW = 1_800_000_000_000
const HOUR = 60 * 60_000

it('returns to the highest tier after its reset and only pulls eligible reserve accounts', async () => {
  await withClaudeAccounts(
    ['first', 'second', 'active', 'reserve', 'paused'],
    ['active', 'second', 'paused', 'reserve', 'first'],
    async ({ homeOf, transcriptPath, settings }) => {
      settings.providerAccountTiers = {
        claude: {
          tiers: [
            { id: 'primary', name: 'Primary', reserve: false },
            { id: 'backup', name: 'Backup', reserve: false },
            { id: 'reserve', name: 'Reserve', reserve: true }
          ],
          accountTier: { active: 'backup', second: 'backup', paused: 'reserve', reserve: 'reserve' }
        }
      }
      settings.pausedAccounts = { claude: ['paused'] }
      const pick = (
        readings: [string, ProviderRateLimits][],
        cooldowns?: Record<string, number>,
        now = NOW
      ) =>
        selectNextHostAccount({
          provider: 'claude',
          settings,
          observations: indexAccountUsageObservations(
            null,
            readings.map(([accountId, rateLimits]) => ({ accountId, rateLimits }))
          ),
          cooldowns,
          launchEnv: {},
          activeAccount: { id: 'active', home: homeOf('active') },
          affectedChats: [
            {
              record: agentSessionRecordFixture({
                sessionId: 'cut-tiered',
                accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: homeOf('active') }
              }),
              transcriptPath
            }
          ],
          now
        })
      const first: [string, ProviderRateLimits] = ['first', sessionReading('first', 100, 0.1)]
      const second: [string, ProviderRateLimits] = ['second', sessionReading('second', 10, 1)]
      const reserve: [string, ProviderRateLimits] = ['reserve', sessionReading('reserve', 0, 1)]
      const paused: [string, ProviderRateLimits] = ['paused', sessionReading('paused', 0, 1)]
      await expect(pick([first, second, reserve])).resolves.toMatchObject({ id: 'second' })
      await expect(
        pick([first, second, reserve], undefined, NOW + HOUR / 10)
      ).resolves.toMatchObject({ id: 'first' })
      // A regular account with no reading may have room, so it goes before a reserve known to.
      await expect(pick([reserve], { second: NOW + HOUR })).resolves.toMatchObject({ id: 'first' })
      // Every regular account is spent or cooling down, so the reserve opens.
      await expect(pick([first, reserve, paused], { second: NOW + HOUR })).resolves.toMatchObject({
        id: 'reserve'
      })
      // A signed-out regular account may still have room, so the reserve stays closed. That holds
      // for the account the switch leaves too, which is no candidate.
      const signedIn = settings.claudeManagedAccounts
      const signedOut = (id: string) =>
        signedIn.map((account) => (account.id === id ? { ...account, signedOutAt: NOW } : account))
      settings.claudeManagedAccounts = signedOut('active')
      await expect(pick([first, reserve, paused], { second: NOW + HOUR })).resolves.toBeUndefined()
      // Paused, it is out of the rotation like any paused account.
      settings.pausedAccounts = { claude: ['paused', 'active'] }
      await expect(pick([first, reserve, paused], { second: NOW + HOUR })).resolves.toMatchObject({
        id: 'reserve'
      })
      settings.pausedAccounts = { claude: ['paused'] }
      settings.claudeManagedAccounts = signedOut('second')
      await expect(pick([first, reserve])).resolves.toBeUndefined()
      settings.reserveAllowed = { claude: true }
      await expect(pick([first, reserve])).resolves.toMatchObject({ id: 'reserve' })
    }
  )
})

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

it('skips a candidate sharing System default quota and applies Fable veto only to Fable chats', async () => {
  await withClaudeAccounts(
    ['covered', 'next'],
    ['covered', 'next'],
    async ({ systemHome, transcriptPath, settings }) => {
      const nextReading = sessionReading('next', 40, 2)
      nextReading.fableWeekly = {
        usedPercent: 100,
        resetsAt: NOW + 5 * HOUR,
        windowMinutes: 10080,
        resetDescription: null
      }
      const observations = indexAccountUsageObservations(null, [
        { accountId: 'next', rateLimits: nextReading }
      ])
      const pick = (model: string, cooldowns?: Record<string, number>) =>
        selectNextHostAccount({
          provider: 'claude',
          settings,
          observations,
          cooldowns,
          launchEnv: {},
          activeAccount: { id: 'covered', home: systemHome, coveredBySystemDefault: true },
          affectedChats: [
            {
              record: agentSessionRecordFixture({
                sessionId: 'cut-chat',
                accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: systemHome },
                options: { model }
              }),
              transcriptPath
            }
          ],
          now: NOW
        })

      // Fable spent reading vetoes 'next' for Fable chat, but allows Sonnet chat.
      await expect(pick('claude-fable-5')).resolves.toBeUndefined()
      await expect(pick('claude-sonnet')).resolves.toMatchObject({ id: 'next' })

      // System-default shared cooldown key skips any covered destination candidate.
      const systemKey = hostCooldownAccountKey('claude', null, false)
      expect(hostCooldownAccountKey('claude', 'covered', true)).toBe(systemKey)
      const pickCoveredFromNext = (cooldowns?: Record<string, number>) =>
        selectNextHostAccount({
          provider: 'claude',
          settings,
          observations: undefined,
          cooldowns,
          launchEnv: {},
          activeAccount: { id: 'next', home: join(systemHome, '..', 'next') },
          affectedChats: [
            {
              record: agentSessionRecordFixture({
                sessionId: 'cut-next',
                accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: systemHome },
                options: { model: 'claude-sonnet' }
              }),
              transcriptPath
            }
          ],
          now: NOW
        })
      await expect(pickCoveredFromNext()).resolves.toMatchObject({ id: 'covered' })
      await expect(pickCoveredFromNext({ [systemKey]: NOW + HOUR })).resolves.toBeUndefined()
    }
  )
})

it('skips paused destinations, still switches away from a paused active account, returns undefined when none remain, and restores eligibility on resume', async () => {
  await withClaudeAccounts(
    ['a', 'b', 'c'],
    ['a', 'b', 'c'],
    async ({ homeOf, transcriptPath, settings }) => {
      const affected = [
        {
          record: agentSessionRecordFixture({
            sessionId: 'cut-paused',
            accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: homeOf('b') }
          }),
          transcriptPath
        }
      ]
      const pick = (paused?: string[]) =>
        selectNextHostAccount({
          provider: 'claude',
          settings: { ...settings, pausedAccounts: paused ? { claude: paused } : {} },
          observations: undefined,
          cooldowns: undefined,
          launchEnv: {},
          activeAccount: { id: 'b', home: homeOf('b') },
          affectedChats: affected,
          now: NOW
        })

      // Pausing the next destination c skips it and wraps to a.
      await expect(pick(['c'])).resolves.toMatchObject({ id: 'a' })
      // Pausing the active account b does not block switching away to c.
      await expect(pick(['b'])).resolves.toMatchObject({ id: 'c' })
      // Pausing every other destination leaves no automatic candidate.
      await expect(pick(['a', 'c'])).resolves.toBeUndefined()
      await expect(pick(['a', 'b', 'c'])).resolves.toBeUndefined()
      // Resuming c restores it as the first destination after b.
      await expect(pick([])).resolves.toMatchObject({ id: 'c' })
    }
  )

  // Only one saved account (paused or not) has no destination.
  await withClaudeAccounts(['only'], ['only'], async ({ homeOf, transcriptPath, settings }) => {
    await expect(
      selectNextHostAccount({
        provider: 'claude',
        settings: { ...settings, pausedAccounts: { claude: ['only'] } },
        observations: undefined,
        cooldowns: undefined,
        launchEnv: {},
        activeAccount: { id: 'only', home: homeOf('only') },
        affectedChats: [
          {
            record: agentSessionRecordFixture({
              sessionId: 'cut-only',
              accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: homeOf('only') }
            }),
            transcriptPath
          }
        ],
        now: NOW
      })
    ).resolves.toBeUndefined()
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

const skipCases: {
  label: string
  ids: string[]
  paused?: string[]
  removeCreds?: string
  cooldowns?: Record<string, number>
  missingTranscript?: boolean
  expected: string
  skipped?: { id: string; reason: string }[]
}[] = [
  { label: 'no-other-account', ids: ['a'], expected: 'no-other-account' },
  {
    label: 'all-paused',
    ids: ['a', 'b'],
    paused: ['b'],
    expected: 'all-paused',
    skipped: [{ id: 'b', reason: 'paused' }]
  },
  {
    label: 'not-signed-in',
    ids: ['a', 'b'],
    removeCreds: 'b',
    expected: 'not-signed-in',
    skipped: [{ id: 'b', reason: 'notSignedIn' }]
  },
  {
    label: 'all-cooling-down',
    ids: ['a', 'b'],
    cooldowns: { b: NOW + HOUR },
    expected: 'all-cooling-down',
    skipped: [{ id: 'b', reason: 'coolingDown' }]
  },
  {
    label: 'history-cannot-move',
    ids: ['a', 'b'],
    missingTranscript: true,
    expected: 'history-cannot-move'
  },
  {
    label: 'precedence cooling over paused',
    ids: ['a', 'b', 'c'],
    paused: ['b'],
    cooldowns: { c: NOW + HOUR },
    expected: 'all-cooling-down',
    skipped: [
      { id: 'b', reason: 'paused' },
      { id: 'c', reason: 'coolingDown' }
    ]
  },
  {
    label: 'precedence paused over not-signed-in',
    ids: ['a', 'b', 'c'],
    paused: ['b'],
    removeCreds: 'c',
    expected: 'all-paused',
    skipped: [
      { id: 'b', reason: 'paused' },
      { id: 'c', reason: 'notSignedIn' }
    ]
  }
]

it.each(skipCases)(
  'resolveNextHostAccount returns skip reason: $label',
  async ({ ids, paused, removeCreds, cooldowns, missingTranscript, expected, skipped }) => {
    await withClaudeAccounts(ids, ids, async ({ homeOf, transcriptPath, settings }) => {
      if (removeCreds) {
        await rm(join(homeOf(removeCreds), '.credentials.json'), { force: true })
      }
      const result = await resolveNextHostAccount({
        provider: 'claude',
        settings: { ...settings, pausedAccounts: paused ? { claude: paused } : {} },
        observations: undefined,
        cooldowns,
        launchEnv: {},
        activeAccount: { id: 'a', home: homeOf('a') },
        affectedChats: [
          {
            record: agentSessionRecordFixture({
              sessionId: 'cut-reason',
              accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: homeOf('a') }
            }),
            transcriptPath: missingTranscript ? undefined : transcriptPath
          }
        ],
        now: NOW
      })
      expect(result).toEqual({ reason: expected, ...(skipped ? { skipped } : {}) })
    })
  }
)

it('skips a Codex login whose access token lapsed months ago, but still admits one that lapsed recently', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-resolver-codex-'))
  installFakeAppEnvironment({ getPath: () => root })
  const DAY = 24 * HOUR
  const jwt = (payload: Record<string, unknown>) =>
    [encodeJwtPart({ alg: 'none' }), encodeJwtPart(payload), ''].join('.')
  const account = (id: string, accessExpiresAt?: number) =>
    createCodexAccountRecord(
      id,
      `${id}@example.test`,
      id,
      createManagedAuth(
        root,
        id,
        JSON.stringify({
          auth_mode: 'chatgpt',
          tokens: {
            account_id: id,
            access_token: accessExpiresAt ? jwt({ exp: accessExpiresAt / 1000 }) : 'opaque',
            refresh_token: 'fixture-refresh',
            id_token: jwt({
              email: `${id}@example.test`,
              'https://api.openai.com/auth': { chatgpt_account_id: id, workspace_account_id: id }
            })
          }
        })
      )
    )
  const accounts = [
    account('a'),
    account('dead', NOW - 180 * DAY),
    account('recent', NOW - DAY),
    account('live', NOW + DAY)
  ]
  const resolve = (activeId: string, order: string[]) =>
    resolveNextHostAccount({
      provider: 'codex',
      settings: {
        codexManagedAccounts: accounts.filter((entry) => order.includes(entry.id)),
        providerAccountOrder: { codex: order }
      },
      observations: undefined,
      cooldowns: undefined,
      launchEnv: {},
      activeAccount: { id: activeId, home: join(root, 'codex-accounts', activeId, 'home') },
      affectedChats: [],
      skipHistoryCheck: true,
      now: NOW
    })
  try {
    await expect(resolve('a', ['a', 'dead', 'recent', 'live'])).resolves.toEqual({
      candidate: { id: 'recent', label: 'recent@example.test' }
    })
    await expect(resolve('recent', ['a', 'recent', 'live', 'dead'])).resolves.toEqual({
      candidate: { id: 'live', label: 'live@example.test' }
    })
    await expect(resolve('live', ['live', 'a'])).resolves.toEqual({
      candidate: { id: 'a', label: 'a@example.test' }
    })
    await expect(resolve('a', ['a', 'dead'])).resolves.toEqual({
      reason: 'not-signed-in',
      skipped: [{ id: 'dead', reason: 'notSignedIn' }]
    })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it.each(['claude', 'codex'] as const)(
  'switches from C to A at reset when A has current weekly room, and to B before reset or without current room (%s)',
  async (provider) => {
    const DAY = 24 * HOUR
    const FRESH_AT = NOW - 5 * 60_000
    const WEEKLY_RESET = NOW + 5 * DAY
    const reading = (
      accountId: string,
      session: ProviderRateLimits['session'],
      weekly: ProviderRateLimits['weekly']
    ): ProviderRateLimits => ({
      provider,
      updatedAt: FRESH_AT,
      status: 'ok',
      error: null,
      session,
      weekly,
      usageMetadata: { readingAccount: { accountId, runtime: 'host', wslDistro: null } }
    })
    const win = (usedPercent: number, windowMinutes: number, resetsAt: number | null) => ({
      usedPercent,
      windowMinutes,
      resetsAt,
      resetDescription: null
    })
    const bRoom = reading('b', win(10, 300, NOW + 4 * HOUR), win(10, 10_080, WEEKLY_RESET))
    const aResetting = reading('a', win(100, 300, NOW), win(35, 10_080, WEEKLY_RESET))
    const aElapsedSpentOnly = reading('a', win(100, 300, NOW), null)
    const aElapsedRoomOnly = reading('a', win(20, 300, NOW), null)
    const aStillSpentWeekly = reading('a', win(100, 300, NOW), win(100, 10_080, WEEKLY_RESET))
    const aResetlessSpentWeekly = reading('a', win(100, 300, NOW), win(100, 10_080, null))
    const demand = {
      provider,
      scope: provider === 'claude' ? ('ordinary' as const) : ('all' as const)
    }
    const evalOpts = { staleMs: 30 * 60_000 }
    const runAssertions = async (
      pick: (aReading: ProviderRateLimits, now: number) => ReturnType<typeof selectNextHostAccount>
    ) => {
      await expect(pick(aResetting, NOW)).resolves.toMatchObject({ id: 'a' })
      await expect(pick(aResetting, NOW - 1)).resolves.toMatchObject({ id: 'b' })
      await expect(pick(aElapsedSpentOnly, NOW)).resolves.toMatchObject({ id: 'b' })
      await expect(pick(aElapsedRoomOnly, NOW)).resolves.toMatchObject({ id: 'b' })
      await expect(pick(aStillSpentWeekly, NOW)).resolves.toMatchObject({ id: 'b' })
      await expect(pick(aResetlessSpentWeekly, NOW)).resolves.toMatchObject({ id: 'b' })
      expect(evaluatePayerDemand(demand, aResetting, NOW, evalOpts).status).toBe('room')
      expect(evaluatePayerDemand(demand, aResetting, NOW - 1, evalOpts)).toMatchObject({
        status: 'spent',
        freesAt: NOW
      })
      expect(evaluatePayerDemand(demand, aElapsedSpentOnly, NOW, evalOpts).status).toBe('unknown')
      expect(evaluatePayerDemand(demand, aElapsedRoomOnly, NOW, evalOpts).status).toBe('unknown')
      expect(evaluatePayerDemand(demand, aStillSpentWeekly, NOW, evalOpts)).toMatchObject({
        status: 'spent',
        freesAt: WEEKLY_RESET
      })
      expect(evaluatePayerDemand(demand, aResetlessSpentWeekly, NOW, evalOpts)).toMatchObject({
        status: 'spent',
        freesAt: null
      })
    }

    if (provider === 'claude') {
      await withClaudeAccounts(
        ['a', 'b', 'c'],
        ['a', 'b', 'c'],
        async ({ homeOf, transcriptPath, settings }) => {
          const affectedChats = [
            {
              record: agentSessionRecordFixture({
                sessionId: 'cut-c',
                accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: homeOf('c') }
              }),
              transcriptPath
            }
          ]
          await runAssertions((aReading, now) =>
            selectNextHostAccount({
              provider: 'claude',
              settings,
              observations: indexAccountUsageObservations(null, [
                { accountId: 'a', rateLimits: aReading },
                { accountId: 'b', rateLimits: bRoom }
              ]),
              cooldowns: undefined,
              launchEnv: {},
              activeAccount: { id: 'c', home: homeOf('c') },
              affectedChats,
              now
            })
          )
        }
      )
      return
    }

    const root = mkdtempSync(join(tmpdir(), 'orca-resolver-codex-abc-'))
    installFakeAppEnvironment({ getPath: () => root })
    const jwt = (payload: Record<string, unknown>) =>
      [encodeJwtPart({ alg: 'none' }), encodeJwtPart(payload), ''].join('.')
    const mkCodex = (id: string) =>
      createCodexAccountRecord(
        id,
        `${id}@example.test`,
        id,
        createManagedAuth(
          root,
          id,
          JSON.stringify({
            auth_mode: 'chatgpt',
            tokens: {
              account_id: id,
              access_token: jwt({ exp: (NOW + DAY) / 1000 }),
              refresh_token: 'fixture-refresh',
              id_token: jwt({
                email: `${id}@example.test`,
                'https://api.openai.com/auth': { chatgpt_account_id: id, workspace_account_id: id }
              })
            }
          })
        )
      )
    const accounts = ['a', 'b', 'c'].map(mkCodex)
    try {
      await runAssertions((aReading, now) =>
        selectNextHostAccount({
          provider: 'codex',
          settings: {
            codexManagedAccounts: accounts,
            providerAccountOrder: { codex: ['a', 'b', 'c'] }
          },
          observations: indexAccountUsageObservations(null, [
            { accountId: 'a', rateLimits: aReading },
            { accountId: 'b', rateLimits: bRoom }
          ]),
          cooldowns: undefined,
          launchEnv: {},
          activeAccount: { id: 'c', home: join(root, 'codex-accounts', 'c', 'home') },
          affectedChats: [],
          skipHistoryCheck: true,
          now
        })
      )
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }
)

it('never clears a fallback cooldown from expired-only usage evidence', () => {
  const until = NOW + 4 * HOUR
  const kAll = 'v1:m:a:all'
  const k5h = 'v1:m:a:c.5h'
  const kFable = 'v1:m:a:c.fableWeekly'
  const settings = {
    accountCooldowns: { claude: { [kAll]: until, [k5h]: until, [kFable]: until } },
    accountFallbackCooldowns: { claude: { [kAll]: until, [k5h]: until, [kFable]: until } }
  }
  const expiredReading: ProviderRateLimits = {
    provider: 'claude',
    updatedAt: NOW,
    status: 'ok',
    error: null,
    session: { usedPercent: 20, windowMinutes: 300, resetsAt: NOW, resetDescription: null },
    weekly: null,
    fableWeekly: { usedPercent: 20, windowMinutes: 10_080, resetsAt: NOW, resetDescription: null },
    usageMetadata: { readingAccount: { accountId: 'a', runtime: 'host', wslDistro: null } }
  }
  const expiredOnly = indexAccountUsageObservations(null, [
    { accountId: 'a', rateLimits: expiredReading }
  ])
  expect(activeCooldownKeys(settings, 'claude', expiredOnly, NOW)).toEqual([kAll, k5h, kFable])
  expect(clearFallbackCooldownsAfterReadings(settings, 'claude', expiredOnly, NOW)).toBeNull()
  expect(roomReadingAt(expiredOnly, 'claude', kAll, NOW - HOUR, NOW)).toBeUndefined()
  expect(roomReadingAt(expiredOnly, 'claude', k5h, NOW - HOUR, NOW)).toBeUndefined()
  expect(createProviderRecoveryCheck('claude', expiredOnly, NOW)(kAll, NOW - HOUR)).toBe(false)

  // Current Fable room clears only the Fable fallback; an elapsed 5h window never notifies 'all'.
  const fableReading: ProviderRateLimits = {
    ...expiredReading,
    fableWeekly: {
      usedPercent: 20,
      windowMinutes: 10_080,
      resetsAt: NOW + HOUR,
      resetDescription: null
    }
  }
  const fableOnlyCurrent = indexAccountUsageObservations(null, [
    { accountId: 'a', rateLimits: fableReading }
  ])
  const cleared: string[] = []
  const patch = clearFallbackCooldownsAfterReadings(
    settings,
    'claude',
    fableOnlyCurrent,
    NOW,
    (key) => cleared.push(key)
  )
  expect(patch?.accountCooldowns?.claude).toEqual({ [kAll]: until, [k5h]: until })
  expect(cleared).toEqual([kFable])
})
