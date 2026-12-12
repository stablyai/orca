import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { resolveCapacityAccount, CAPACITY_UNAVAILABLE } from './capacity-account-routing'
import { indexAccountUsageObservations } from '../../../shared/agent-usage/rate-limits/account-usage-observations'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import {
  installClaudeProfileRouter,
  getClaudeProfileRouter
} from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { pinnedClaudeAccountRecipe } from '../../claude/structured/launch/claude-capacity-account-pin'
import { ClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-router'
import { claudeStateFile } from '../../claude-accounts/sign-in/claude-account-folder'
import { agentSessionRecordFixture } from '../../native-chat/testing/agent-session-record-test-fixture'
import { withSignOutVerdict } from '../../rate-limits/service/service-result-policy'
import {
  hostCooldownAccountKey,
  resolveNextHostAccount,
  selectNextHostAccount
} from './next-account-resolution'

const NOW = 1_800_000_000_000
const HOUR = 60 * 60_000

it('routes personal first, admits only Work surplus, and never changes the default account', async () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(NOW)
  try {
    await withClaudeAccounts(
      ['personal', 'work'],
      ['personal', 'work'],
      async ({ homeOf, systemHome, settings }) => {
        settings.activeClaudeManagedAccountId = 'work'
        settings.accountCapacityRouting = true
        settings.accountBudgets = {
          claude: {
            work: {
              windows: {
                session: { minimumPercent: 20, otherUsePerDayPercent: 5, inFlightPercent: 0 }
              }
            }
          }
        }
        let personal = sessionReading('personal', 50, 2)
        let work = sessionReading('work', 50, 2)
        let systemUsage: ProviderRateLimits | null = null
        const resolve = () =>
          resolveCapacityAccount({
            provider: 'claude',
            settings,
            prepare: false,
            assertCurrent: () => {},
            services: {
              rateLimits: {
                cachedAccountUsage: () =>
                  indexAccountUsageObservations(systemUsage, [
                    { accountId: 'personal', rateLimits: personal },
                    { accountId: 'work', rateLimits: work }
                  ])
              },
              codexAccounts: {
                runtimeHomeService: {
                  resolveCodexManagedAccountHomeForInactiveFetch: async () => ({ kind: 'skip' }),
                  prepareAccountHistory: async () => {
                    throw new Error('wrong provider')
                  }
                }
              }
            }
          })
        expect(await resolve()).toEqual({ variable: 'CLAUDE_CONFIG_DIR', path: homeOf('personal') })
        personal = sessionReading('personal', 100, 2)
        expect(await resolve()).toEqual({ variable: 'CLAUDE_CONFIG_DIR', path: homeOf('work') })
        work = sessionReading('work', 80, 2)
        await expect(resolve()).rejects.toThrow(CAPACITY_UNAVAILABLE)
        work = sessionReading('work', 0, 2, NOW - 300_001)
        await expect(resolve()).rejects.toThrow(CAPACITY_UNAVAILABLE)
        await writeFile(
          claudeStateFile(undefined, dirname(systemHome)),
          JSON.stringify({
            oauthAccount: {
              emailAddress: 'personal@example.test',
              organizationUuid: 'personal-org'
            }
          })
        )
        await writeFile(
          join(systemHome, '.credentials.json'),
          JSON.stringify({ claudeAiOauth: { accessToken: 'fixture-only' } })
        )
        settings.accountBudgets.claude!['claude-system-default'] = { windows: {} }
        systemUsage = sessionReading(null, 25, 2)
        expect(await resolve()).toEqual({ variable: 'CLAUDE_CONFIG_DIR', path: systemHome })
        const env = { CLAUDE_CONFIG_DIR: homeOf('work') }
        expect(await pinnedClaudeAccountRecipe(getClaudeProfileRouter(), env, systemHome)).toEqual({
          route: 'system',
          home: systemHome,
          configDir: null
        })
        expect(env).toEqual({})
        expect(settings.activeClaudeManagedAccountId).toBe('work')
      }
    )
  } finally {
    clock.mockRestore()
  }
})

it('never automatically spends a protected reserve, including when usage cannot be verified', async () => {
  await withClaudeAccounts(
    ['personal', 'work'],
    ['personal', 'work'],
    async ({ homeOf, transcriptPath, settings }) => {
      settings.accountBudgets = {
        claude: {
          work: {
            windows: {
              session: { minimumPercent: 20, otherUsePerDayPercent: 0, inFlightPercent: 5 }
            }
          }
        }
      }
      const base = {
        provider: 'claude' as const,
        settings,
        cooldowns: undefined,
        launchEnv: {},
        activeAccount: { id: 'personal', home: homeOf('personal') },
        affectedChats: [
          {
            record: agentSessionRecordFixture({
              sessionId: 'reserve-chat',
              accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: homeOf('personal') }
            }),
            transcriptPath
          }
        ],
        now: NOW
      }
      for (const usage of [
        sessionReading('work', 80, 2),
        sessionReading('work', 0, 2, NOW - 300_001),
        null
      ]) {
        expect(
          await resolveNextHostAccount({
            ...base,
            observations: indexAccountUsageObservations(null, [
              { accountId: 'work', rateLimits: usage }
            ])
          })
        ).toMatchObject({ reason: 'capacity-reserved' })
      }
      expect(
        await resolveNextHostAccount({
          ...base,
          observations: indexAccountUsageObservations(null, [
            { accountId: 'work', rateLimits: sessionReading('work', 70, 2) }
          ])
        })
      ).toMatchObject({ candidate: { id: 'work' } })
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

      const staleSpentC = indexAccountUsageObservations(null, [
        { accountId: 'c', rateLimits: sessionReading('c', 100, 2, NOW - 10 * HOUR) }
      ])
      await expect(
        selectNextHostAccount({
          provider: 'claude',
          settings,
          observations: staleSpentC,
          cooldowns: undefined,
          launchEnv: {},
          activeAccount: { id: 'b', home: homeOf('b') },
          affectedChats: affected,
          now: NOW
        })
      ).resolves.toMatchObject({ id: 'c' })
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
