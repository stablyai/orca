import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { prepareClaudeLaunchAccount } from '../../claude/structured/launch/claude-launch-account'
import { RoundRobinLane } from './round-robin'
import { withMovedAccountHome } from '../../runtime/agent-session/ownership/agent-session-owner-proof'
import { expect, it, onTestFinished, vi } from 'vitest'
import { indexAccountUsageObservations } from '../../../shared/agent-usage/rate-limits/account-usage-observations'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import { installClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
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
    router: ClaudeProfileRouter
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
    runSetup: async () => ({ outcome: 'prepared', warnings: [], surfaces: {} }),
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
      router,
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
        observations: Parameters<typeof selectNextHostAccount>[0]['observations']
      ) =>
        selectNextHostAccount({
          provider: 'claude',
          settings,
          observations,
          cooldowns: undefined,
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

it('launches a pinned Claude profile without changing the host or falling back when the login disappears', async () => {
  await withClaudeAccounts(['a', 'b'], [], async ({ router, settings, homeOf }) => {
    settings.agentStatusHooksEnabled = false
    settings.activeClaudeManagedAccountId = 'a'
    const env = { CLAUDE_CONFIG_DIR: homeOf('a') }
    const launch = () => prepareClaudeLaunchAccount(router, env, homeOf('b'), false, 'b')
    expect(await launch()).toEqual({ route: 'managed', accountId: 'b', home: homeOf('b') })
    expect(env.CLAUDE_CONFIG_DIR).toBe(homeOf('b'))
    expect(router.selectedProfile()?.accountId).toBe('a')
    await rm(join(homeOf('b'), '.credentials.json'))
    await expect(launch()).rejects.toThrow('unavailable')
  })
})

it('skips settings-file API keys on assignment and rejects one added before Claude launch', async () => {
  await withClaudeAccounts(['a', 'b'], ['a', 'b'], async ({ settings, homeOf, router }) => {
    settings.roundRobinAccounts = { claude: { enabled: true, ids: ['a', 'b'] } }
    const override = (id: string) =>
      writeFile(
        join(homeOf(id), 'settings.json'),
        JSON.stringify({ env: { ANTHROPIC_API_KEY: 'fixture' } })
      )
    await override('a')
    const pin = await new RoundRobinLane().start({
      sessionId: 'fresh',
      provider: 'claude',
      settings: () => settings,
      usage: () => undefined,
      launchEnv: {},
      location: { executionHostId: 'local', wslDistro: null },
      existing: () => undefined
    })
    expect(pin?.roundRobinAccountId).toBe('b')
    await override('b')
    await expect(prepareClaudeLaunchAccount(router, {}, homeOf('b'), false, 'b')).rejects.toThrow(
      'override'
    )
  })
})

it('serializes independent starts, preserves pins across retries and owner replacement, and keeps opt-out inert', async () => {
  await withClaudeAccounts(
    ['a', 'b', 'c', 'other'],
    ['c', 'other', 'b', 'a'],
    async ({ settings, homeOf }) => {
      const lane = new RoundRobinLane()
      const input = {
        provider: 'claude' as const,
        settings: () => settings,
        usage: () => undefined,
        launchEnv: {},
        location: { executionHostId: 'local' as const, wslDistro: null },
        existing: () => undefined
      }
      const start = (sessionId: string) => lane.start({ ...input, sessionId })
      expect(await start('off')).toBeUndefined()
      settings.roundRobinAccounts = { claude: { enabled: true, ids: ['a', 'b', 'c'] } }
      expect(
        await lane.start({
          ...input,
          sessionId: 'explicit',
          launchEnv: { CLAUDE_CONFIG_DIR: homeOf('a') }
        })
      ).toBeUndefined()
      expect(
        await lane.start({
          ...input,
          sessionId: 'remote',
          location: { ...input.location, executionHostId: 'ssh:other' }
        })
      ).toBeUndefined()
      expect(
        await lane.start({
          ...input,
          sessionId: 'wsl',
          location: { ...input.location, wslDistro: 'Ubuntu' }
        })
      ).toBeUndefined()
      const pins = await Promise.all(['one', 'two', 'one', 'three', 'four'].map(start))
      expect(pins.map((pin) => pin?.roundRobinAccountId)).toEqual(['c', 'b', 'c', 'a', 'c'])
      const record = agentSessionRecordFixture({
        sessionId: 'two',
        provider: 'claude',
        accountHome: pins[1]!
      })
      const proved = withMovedAccountHome(record, record, {
        variable: 'CLAUDE_CONFIG_DIR',
        path: homeOf('a')
      })
      settings.roundRobinAccounts.claude!.enabled = false
      expect(await start('five')).toBeUndefined()
      expect(
        await new RoundRobinLane().start({ ...input, sessionId: 'two', existing: () => proved })
      ).toEqual({
        variable: 'CLAUDE_CONFIG_DIR',
        path: homeOf('b'),
        roundRobinAccountId: 'b'
      })
    }
  )
})

it('refuses shared, paused, signed-out, spent and cooling accounts without falling back or consuming a turn', async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  onTestFinished(() => {
    vi.useRealTimers()
  })
  await withClaudeAccounts(
    ['covered', 'paused', 'signed', 'spent', 'cooling'],
    [],
    async ({ settings, homeOf }) => {
      const lane = new RoundRobinLane()
      settings.roundRobinAccounts = {
        claude: { enabled: true, ids: settings.claudeManagedAccounts.map((a) => a.id) }
      }
      settings.pausedAccounts = { claude: ['paused'] }
      settings.claudeManagedAccounts[2]!.signedOutAt = NOW
      settings.accountCooldowns = { claude: { cooling: NOW + HOUR } }
      const usage = indexAccountUsageObservations(null, [
        {
          accountId: 'spent',
          rateLimits: sessionReading('spent', 100, 2)
        }
      ])
      const start = (sessionId: string) =>
        lane.start({
          sessionId,
          provider: 'claude',
          settings: () => settings,
          usage: () => usage,
          launchEnv: {},
          location: { executionHostId: 'local', wslDistro: null },
          existing: () => undefined
        })
      await expect(start('one')).rejects.toThrow('No eligible')
      settings.accountCooldowns = {}
      expect((await start('one'))?.path).toBe(homeOf('cooling'))
      expect((await start('two'))?.path).toBe(homeOf('cooling'))
    }
  )
})
