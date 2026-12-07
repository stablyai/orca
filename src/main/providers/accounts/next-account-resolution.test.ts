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
import { hostCooldownAccountKey, selectNextHostAccount } from './next-account-resolution'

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
      await expect(pick([first, reserve])).resolves.toBeUndefined()
      settings.reserveAllowed = { claude: true }
      await expect(pick([first, reserve])).resolves.toEqual({
        id: 'reserve',
        label: 'reserve@example.test'
      })
      settings.reserveAllowed = { claude: false }
      const cooldown = { second: NOW + HOUR }
      await expect(pick([first, reserve, paused], cooldown)).resolves.toMatchObject({
        id: 'reserve',
        reserveCrunch: true
      })
      await expect(pick([first, paused], cooldown)).resolves.toBeUndefined()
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

it('picks by the chat model from usage reads and falls back only when no account has room for it', async () => {
  await withClaudeAccounts(
    ['active', 'full', 'failed', 'unread', 'room'],
    ['active', 'full', 'failed', 'unread', 'room'],
    async ({ homeOf, transcriptPath, settings }) => {
      const fable = (accountId: string, usedPercent: number): ProviderRateLimits => ({
        ...sessionReading(accountId, 10, 1),
        fableWeekly: {
          usedPercent,
          resetsAt: NOW + 24 * HOUR,
          windowMinutes: 10080,
          resetDescription: null
        }
      })
      const failed: ProviderRateLimits = {
        ...fable('failed', 0),
        status: 'error',
        error: 'rate limited'
      }
      const pick = (readings: ProviderRateLimits[], model: string, fallbackModel?: string) =>
        selectNextHostAccount({
          provider: 'claude',
          settings,
          observations: indexAccountUsageObservations(
            null,
            readings.map((rateLimits) => ({
              accountId: rateLimits.usageMetadata?.readingAccount?.accountId ?? '',
              rateLimits
            }))
          ),
          cooldowns: undefined,
          launchEnv: {},
          activeAccount: { id: 'active', home: homeOf('active') },
          affectedChats: [
            {
              record: agentSessionRecordFixture({
                sessionId: 'cut-model',
                accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: homeOf('active') },
                options: { model }
              }),
              transcriptPath
            }
          ],
          ...(fallbackModel ? { fallbackModel } : {}),
          now: NOW
        })

      // Full, failed and unread accounts are no target for a Fable chat; the one with room is.
      const readings = [fable('full', 100), failed, fable('room', 3)]
      await expect(pick(readings, 'fable', 'opus')).resolves.toEqual({
        id: 'room',
        label: 'room@example.test'
      })
      // No Fable room anywhere: the chat waits unless a fallback model is set.
      const spent = [fable('full', 100), failed, fable('room', 100)]
      await expect(pick(spent, 'fable')).resolves.toBeUndefined()
      await expect(pick(spent, 'fable', 'opus')).resolves.toEqual({
        id: 'full',
        label: 'full@example.test',
        modelFallback: true
      })
      // A chat on a model with no window of its own is judged by the shared windows alone.
      await expect(pick(spent, 'opus', 'sonnet')).resolves.toEqual({
        id: 'full',
        label: 'full@example.test'
      })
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
