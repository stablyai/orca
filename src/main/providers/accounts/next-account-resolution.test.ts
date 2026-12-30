import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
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
import { CLAUDE_NON_SUBSCRIPTION_ENV } from '../../claude/structured/lifecycle/claude-structured-acquisition-message'
import { nativeChatShellEnvironmentPolicy } from '#shared/native-chat/settings/native-chat-shell-environment'
import { createStructuredAgentEnvironmentResolvers } from '../../runtime/agent-session/environment/structured-agent-shell-environment'
import { makeReading } from './automatic-switch.test-fixture'
import { switchManagedAccountBeforeLaunch } from './switch-before-launch'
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

it('switches at launch only when Claude external billing is disabled', async (ctx) => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(NOW)
  ctx.onTestFinished(() => clock.mockRestore())
  await withClaudeAccounts(['a', 'b'], ['a', 'b'], async ({ homeOf, settings }) => {
    settings.automaticAccountSwitching = true
    settings.automaticAccountFiveHourPercent = 90
    settings.activeClaudeManagedAccountId = 'a'
    const reading = (id: string, used: number) =>
      makeReading('claude', id, {
        session: [used, NOW + HOUR],
        weekly: [20, NOW + HOUR],
        updatedAt: NOW
      })
    const active = reading('a', 95)
    const observations = indexAccountUsageObservations(active, [
      { accountId: 'b', rateLimits: reading('b', 20) }
    ])
    const usage = {
      cachedAccountUsage: () => observations,
      cachedUsageRevision: () => 1,
      usageReading: () => active
    }
    const shell = { CLAUDE_CODE_USE_BEDROCK: '0' }
    let shellRevision = 1
    let recaptureBeforeCommit = false
    const selection = {
      accountMutationIdle: () => true,
      selectHostAccountIfIdle: async (id: string, beforeCommit: (idle: () => boolean) => void) => {
        if (recaptureBeforeCommit) {
          shell.CLAUDE_CODE_USE_BEDROCK = '1'
          shellRevision++
        }
        beforeCommit(() => true)
        settings.activeClaudeManagedAccountId = id
      }
    }
    for (const name of CLAUDE_NON_SUBSCRIPTION_ENV) {
      vi.stubEnv(name, undefined)
    }
    ctx.onTestFinished(() => {
      vi.unstubAllEnvs()
    })
    const environment = createStructuredAgentEnvironmentResolvers({
      processEnvironment: {},
      resolveEnvironment: async () => shell,
      resolveShellEnvironmentPolicy: () => nativeChatShellEnvironmentPolicy(settings)
    })
    const launch = async (bedrock?: string, key = '') => {
      settings.activeClaudeManagedAccountId = 'a'
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only launch, usage and selection ports are used.
      await switchManagedAccountBeforeLaunch('claude', {
        settings: () => settings,
        hostAccountSelection: () => selection,
        usageRateLimits: () => usage,
        shellEnvironmentRevision: () => shellRevision,
        hostAgentBaseEnvironment: () => environment.resolveBaseEnvironment(),
        structuredAgentLaunchEnv: () => ({
          ...(bedrock === undefined ? {} : { CLAUDE_CODE_USE_BEDROCK: bedrock }),
          ANTHROPIC_API_KEY: key
        }),
        hostLaunchHome: async () => ({ variable: 'CLAUDE_CONFIG_DIR', path: homeOf('a') })
      } as unknown as Parameters<typeof switchManagedAccountBeforeLaunch>[1])
      return settings.activeClaudeManagedAccountId
    }
    expect(await launch(' YES ')).toBe('a')
    expect(await launch('0', 'fixture')).toBe('a')
    expect(await launch('0')).toBe('b')
    const childFlag = async () =>
      (await environment.resolveAgentEnvironment('claude')).CLAUDE_CODE_USE_BEDROCK
    expect(await childFlag()).toBe('0')
    recaptureBeforeCommit = true
    await expect(launch()).rejects.toThrow('Launch account selection superseded')
    expect(settings.activeClaudeManagedAccountId).toBe('a')
    recaptureBeforeCommit = false
    expect(await childFlag()).toBe('1')
    expect(await launch('0')).toBe('b')
    const inherited = await launch()
    settings.nativeChatInheritShellEnvironment = false
    expect(await childFlag()).toBeUndefined()
    expect(await launch()).toBe('b')
    expect(inherited).toBe('a')
    settings.nativeChatShellEnvironmentVariables = ['CLAUDE_CODE_USE_BEDROCK']
    expect(await launch()).toBe('a')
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
