import {
  switchAccountAfterLimit,
  MANAGED_ACCOUNT_LANES,
  type AutomaticAccountSwitchCut
} from './automatic-account-switch'
import type { AutomaticSwitchAdapter } from './automatic-switch-adapter'
import {
  exhaustedCuts,
  switchDecision
} from '../../native-chat/agent-session-wire/recovery/structured-agent-session-switch-eligibility'
import { claudeCodexUsableStartAccount } from '../../runtime/agent-session/installation/usage-limit-usable-account'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import * as history from './account-recovery-history'
import * as switches from './automatic-account-switch'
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

it('selects accounts from the top of order, honors cooldowns and fresh vetoes, and admits unknown destinations', async () => {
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
      // Starting on b picks a from the top of order, even with no usage observations (unknown is eligible).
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
      ).resolves.toMatchObject({ id: 'a' })

      // Cooldown on a falls through to c.
      await expect(
        selectNextHostAccount({
          provider: 'claude',
          settings,
          observations: undefined,
          cooldowns: { a: NOW + HOUR },
          launchEnv: {},
          activeAccount: { id: 'b', home: homeOf('b') },
          affectedChats: affected,
          now: NOW
        })
      ).resolves.toMatchObject({ id: 'c' })

      // Fresh spent reading vetoes a and falls through to unknown c; stale spent reading does not veto a.
      const freshSpentA = indexAccountUsageObservations(null, [
        { accountId: 'a', rateLimits: sessionReading('a', 100, 2, NOW) }
      ])
      await expect(
        selectNextHostAccount({
          provider: 'claude',
          settings,
          observations: freshSpentA,
          cooldowns: undefined,
          launchEnv: {},
          activeAccount: { id: 'b', home: homeOf('b') },
          affectedChats: affected,
          now: NOW
        })
      ).resolves.toMatchObject({ id: 'c' })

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
      const staleSpentA = (resetHours: number) =>
        indexAccountUsageObservations(null, [
          {
            accountId: 'a',
            rateLimits: sessionReading('a', 100, resetHours, NOW - 10 * HOUR)
          }
        ])
      const a = settings.claudeManagedAccounts!.find((account) => account.id === 'a')!
      a.lastAuthenticatedAt = NOW - 20 * HOUR
      await expect(pickFromB(staleSpentA(2))).resolves.toMatchObject({ id: 'c' })
      // A spent weekly window with no reset beside it does not hide the session's known reset.
      const unknownWeekly = sessionReading('a', 100, 2, NOW - 10 * HOUR)
      unknownWeekly.weekly = {
        usedPercent: 100,
        resetsAt: null,
        windowMinutes: 10080,
        resetDescription: null
      }
      await expect(
        pickFromB(
          indexAccountUsageObservations(null, [{ accountId: 'a', rateLimits: unknownWeekly }])
        )
      ).resolves.toMatchObject({ id: 'c' })
      // ...and not after it, or once the account signed in again since the reading.
      await expect(pickFromB(staleSpentA(-1))).resolves.toMatchObject({ id: 'a' })
      a.lastAuthenticatedAt = NOW
      await expect(pickFromB(staleSpentA(2))).resolves.toMatchObject({ id: 'a' })

      // A later account known to have room beats an earlier unknown or stale one.
      const roomOnC = (updatedAt: number) =>
        indexAccountUsageObservations(null, [
          { accountId: 'c', rateLimits: sessionReading('c', 40, 2, updatedAt) }
        ])
      await expect(pickFromB(roomOnC(NOW))).resolves.toMatchObject({ id: 'c' })
      await expect(pickFromB(roomOnC(NOW - 10 * HOUR))).resolves.toMatchObject({ id: 'a' })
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

      const follow = (model: string) =>
        claudeCodexUsableStartAccount(
          agentSessionRecordFixture({
            sessionId: 'follow',
            provider: 'claude',
            options: { model }
          }),
          { ...settings, activeClaudeManagedAccountIdsByRuntime: { host: 'next', wsl: {} } },
          { cachedAccountUsage: () => observations },
          NOW
        )
      expect(follow('claude-fable-5')).toBeNull()
      expect(follow('claude-sonnet')).toBeTruthy()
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

      // Pausing the top destination a skips it and falls through to c.
      await expect(pick(['a'])).resolves.toMatchObject({ id: 'c' })
      // Pausing the active account b does not block switching away to top destination a.
      await expect(pick(['b'])).resolves.toMatchObject({ id: 'a' })
      // Pausing every other destination leaves no automatic candidate.
      await expect(pick(['a', 'c'])).resolves.toBeUndefined()
      await expect(pick(['a', 'b', 'c'])).resolves.toBeUndefined()
      // Resuming a restores it as the first destination from the top.
      await expect(pick([])).resolves.toMatchObject({ id: 'a' })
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
      const signedOutA: ProviderRateLimits = {
        provider: 'claude',
        updatedAt: NOW - 10 * HOUR,
        status: 'error',
        error: 'Sign in again to use this account.',
        session: null,
        weekly: null,
        usageMetadata: {
          failureKind: 'missing-credentials',
          attemptedAccount: { accountId: 'a', runtime: 'host', wslDistro: null }
        }
      }
      const signedInAt = (at: number) =>
        settings.claudeManagedAccounts.map((account) =>
          account.id === 'a' ? { ...account, lastAuthenticatedAt: at } : account
        )
      const pick = (accounts = signedInAt(NOW - 20 * HOUR), observed = signedOutA) =>
        selectNextHostAccount({
          provider: 'claude',
          settings: { ...settings, claudeManagedAccounts: accounts },
          observations: indexAccountUsageObservations(null, [
            { accountId: 'a', rateLimits: observed }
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

      await expect(pick()).resolves.toMatchObject({ id: 'c' })
      // Signing a in again after that verdict makes it eligible.
      await expect(pick(signedInAt(NOW - HOUR))).resolves.toMatchObject({ id: 'a' })

      // A later network error keeps the sign-out until a signs in again.
      const networkError: ProviderRateLimits = {
        ...signedOutA,
        updatedAt: NOW - HOUR,
        error: 'Claude usage is unavailable.',
        usageMetadata: {
          failureKind: 'network',
          attemptedAccount: signedOutA.usageMetadata?.attemptedAccount
        }
      }
      const kept = withSignOutVerdict(networkError, networkError, signedOutA)
      await expect(pick(undefined, kept)).resolves.toMatchObject({ id: 'c' })
      await expect(pick(signedInAt(NOW - 5 * HOUR), kept)).resolves.toMatchObject({ id: 'a' })

      // A login whose access and refresh tokens are both past their stored expiry can't renew.
      await writeFile(
        join(homeOf('c'), '.credentials.json'),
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

it.each([false, true])(
  'shares home resolution for 100 distinct active resets (vary recovered reset %s)',
  async (vary) => {
    await withClaudeAccounts(['c', 'a', 'b'], ['c', 'a', 'b'], async ({ settings, homeOf }) => {
      settings.automaticAccountSwitching = true
      settings.activeClaudeManagedAccountIdsByRuntime = { host: 'c', wsl: {} }
      const home = { variable: 'CLAUDE_CONFIG_DIR' as const, path: homeOf('c') }
      settings.accountCooldowns = { claude: { b: NOW + HOUR } }
      const cuts = Array.from({ length: 100 }, (_, i) => {
        const id = `chat-${i}`
        const entry: switches.AutomaticAccountSwitchCut = {
          id,
          home,
          record: agentSessionRecordFixture({
            sessionId: id,
            provider: 'claude',
            accountHome: home
          }),
          cut: { turnItemId: id, turnEndedAt: NOW - 1000, chain: 2, fence: 1 }
        }
        entry.sourceProof = { kind: 'managed', accountId: 'c' }
        entry.cut.resetsAt = NOW + HOUR + i
        entry.cut.quota = {
          retries: 0,
          visited: [
            { id: 'a', home: homeOf('a'), reset: NOW - 100 - (vary ? i : 0) },
            { id: 'b', home: homeOf('b'), reset: NOW + HOUR },
            { id: 'c', home: homeOf('c'), reset: entry.cut.resetsAt }
          ]
        }
        return entry
      })
      const paths = vi.spyOn(history, 'canonicalPath')
      try {
        const result = await switches.switchAccountAfterLimit(
          {
            provider: 'claude',
            cuts,
            isCurrent: () => true,
            commitAtCut: (_, run) => run()
          },
          {
            lane: switches.MANAGED_ACCOUNT_LANES.claude,
            settings: () => settings,
            saveState: (patch) => {
              Object.assign(settings, patch)
            },
            rateLimits: null,
            launchEnv: () => ({}),
            launchHome: async () => cuts[0]!.home,
            transcript: async () => undefined,
            deferChatHistory: true,
            canPrepare: () => true,
            now: () => NOW,
            select: () => undefined
          }
        )
        expect(paths.mock.calls).toHaveLength(3)
        const resets = result && 'reasons' in result ? result.recovered : undefined
        expect(cuts.map((cut) => resets?.get(cut))).toEqual(
          Array.from({ length: 100 }, (_, i) => NOW - 100 - (vary ? i : 0))
        )
      } finally {
        paths.mockRestore()
      }
    })
  }
)

it('excludes recovered and aliased launches after reorder and distinguishes a wait from exhaustion', async () => {
  await withClaudeAccounts(
    ['a', 'b', 'c', 'paused', 'out'],
    ['c', 'a', 'paused', 'out', 'b'],
    async ({ homeOf, settings }) => {
      const input = {
        provider: 'claude' as const,
        settings: {
          ...settings,
          pausedAccounts: { claude: ['paused'] },
          claudeManagedAccounts: settings.claudeManagedAccounts.map((a) =>
            a.id === 'out' ? { ...a, signedOutAt: NOW } : a
          )
        },
        observations: undefined,
        cooldowns: undefined,
        launchEnv: {},
        activeAccount: { id: 'b', home: homeOf('b') },
        affectedChats: [],
        skipHistoryCheck: true,
        now: NOW,
        quota: {
          visited: [
            { id: 'renamed', home: homeOf('a'), reset: NOW - 100 },
            { id: 'b', home: homeOf('b') }
          ],
          retries: 1
        }
      }
      expect(await resolveNextHostAccount(input)).toMatchObject({ candidate: { id: 'c' } })
      const spent = {
        ...input,
        activeAccount: { id: 'c', home: homeOf('c') },
        cooldowns: { b: NOW + HOUR },
        quota: { visited: [...input.quota.visited, { id: 'c', home: homeOf('c') }], retries: 1 }
      }
      expect(await resolveNextHostAccount(spent)).toMatchObject({
        recoveredIds: new Set(['renamed'])
      })
      expect(
        await resolveNextHostAccount({ ...spent, cooldowns: { ...spent.cooldowns, a: NOW + HOUR } })
      ).toMatchObject({ reason: 'not-signed-in' })
    }
  )
})

it.each([
  'batch-fable',
  'batch-sonnet',
  'first',
  'late',
  'available',
  'history',
  'signed-out',
  'paused',
  'recovered',
  'cap'
])('explains model exhaustion only when the roster is spent (%s)', async (mode) => {
  await withClaudeAccounts(['a', 'b', 'c'], ['a', 'b', 'c'], async ({ homeOf, settings }) => {
    const home = { variable: 'CLAUDE_CONFIG_DIR' as const, path: homeOf('a') }
    const chat = (model: string): AutomaticAccountSwitchCut => ({
      id: model,
      home,
      launchedAccountId: 'a',
      sourceProof: { kind: 'managed', accountId: 'a' },
      record: agentSessionRecordFixture({
        sessionId: model,
        provider: 'claude',
        accountHome: home,
        options: { model }
      }),
      cut: {
        chain: 0,
        fence: 1,
        turnItemId: model,
        turnEndedAt: NOW - 1000,
        resetsAt: NOW + HOUR
      }
    })
    const fable = chat('claude-fable-5')
    const sonnet = chat('claude-sonnet')
    const usage = sessionReading('b', 40, 2)
    usage.fableWeekly = {
      usedPercent: 100,
      resetsAt: NOW + HOUR,
      windowMinutes: 10080,
      resetDescription: null
    }
    const observations = indexAccountUsageObservations(null, [
      { accountId: 'b', rateLimits: usage }
    ])
    settings.automaticAccountSwitching = true
    settings.activeClaudeManagedAccountIdsByRuntime = { host: 'a', wsl: {} }
    settings.pausedAccounts = { claude: ['c'] }
    const adapter: AutomaticSwitchAdapter = {
      provider: 'claude',
      label: 'Claude',
      idle: () => true,
      after: () => 0,
      stateKey: () => '',
      accountCount: () => 3,
      historyTarget: () => settings.activeClaudeManagedAccountIdsByRuntime!.host,
      canFollow: async () => mode !== 'history',
      switch: (request) =>
        switchAccountAfterLimit(
          { ...request, provider: 'claude' },
          {
            lane: MANAGED_ACCOUNT_LANES.claude,
            settings: () => settings,
            saveState: (patch) => {
              settings = { ...settings, ...patch }
            },
            rateLimits: { cachedAccountUsage: () => observations },
            launchEnv: () => ({}),
            launchHome: async () => home,
            transcript: async () => undefined,
            deferChatHistory: true,
            canPrepare: () => true,
            now: () => NOW,
            select: async (id, beforeCommit) => {
              beforeCommit(() => true)
              settings = {
                ...settings,
                activeClaudeManagedAccountIdsByRuntime: { host: id, wsl: {} }
              }
              return { activeAccountId: id }
            }
          }
        )
    }
    const run = (...entries: AutomaticAccountSwitchCut[]) => {
      const { cuts } = switchDecision(
        adapter,
        entries,
        entries.map((e) => e.id),
        NOW,
        0,
        () => mode === 'history'
      )
      return adapter.switch({
        provider: 'claude',
        hostId: 'host',
        cuts,
        isCurrent: () => true,
        commitAtCut: (_, run) => run()
      })
    }
    if (mode === 'first') {
      expect(exhaustedCuts(await run(fable))(fable)).toBe(true)
    }
    const batch = mode.startsWith('batch')
    const result = await run(
      ...(batch ? (mode === 'batch-fable' ? [fable, sonnet] : [sonnet, fable]) : [sonnet])
    )
    expect(result).toMatchObject({ id: sonnet.id, handled: [{ id: sonnet.id }] })
    expect(settings.activeClaudeManagedAccountIdsByRuntime.host).toBe('b')
    expect(exhaustedCuts(result)(sonnet)).toBe(false)
    if (batch) {
      expect(exhaustedCuts(result)(fable)).toBe(true)
      return
    }
    if (mode === 'available' || mode === 'recovered' || mode === 'signed-out') {
      settings.pausedAccounts = {}
    }
    if (mode === 'signed-out') {
      settings.claudeManagedAccounts = settings.claudeManagedAccounts.map((a) =>
        a.id === 'c' ? { ...a, signedOutAt: NOW } : a
      )
    }
    if (mode === 'paused') {
      settings.pausedAccounts = { claude: ['b', 'c'] }
    }
    if (mode === 'history') {
      usage.fableWeekly = null
    }
    if (mode === 'recovered') {
      settings.accountCooldowns = {}
      fable.cut.chain = 1
      fable.home = { ...home, path: homeOf('c') }
      fable.launchedAccountId = 'c'
      fable.sourceProof = { kind: 'managed', accountId: 'c' }
      fable.cut.quota = {
        visited: [
          { id: 'a', home: homeOf('a'), reset: NOW - 1 },
          { id: 'c', home: homeOf('c') }
        ],
        retries: 0
      }
    }
    if (mode === 'cap') {
      fable.cut.chain = 5
      fable.cut.quota = { visited: [{ id: 'a', home: homeOf('a') }], retries: 5 }
    }
    expect(exhaustedCuts(await run(fable))(fable)).toBe(mode === 'late' || mode === 'first')
    expect(settings.activeClaudeManagedAccountIdsByRuntime.host).toBe('b')
  })
})
