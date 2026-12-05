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
import { resolveNextAccount, resolveNextAccountForHost } from './next-account-resolution'

const NOW = 1_800_000_000_000
const HOUR = 60 * 60_000

function sessionReading(
  accountId: string | null,
  usedPercent: number,
  resetHours: number
): ProviderRateLimits {
  return {
    provider: 'claude',
    updatedAt: NOW,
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

async function withSharedClaudeLogin(
  run: (input: {
    home: string
    transcriptPath: string
    settings: ReturnType<typeof getDefaultSettings>
  }) => Promise<void>
) {
  const root = await mkdtemp(join(tmpdir(), 'orca-resolver-'))
  const settings = getDefaultSettings(root)
  settings.experimentalAccountSwitching = true
  settings.claudeManagedAccounts = ['current', 'next'].map((id) => ({
    id,
    email: `${id}@example.test`,
    authMethod: 'subscription-oauth',
    managedAuthPath: '',
    createdAt: NOW,
    lastAuthenticatedAt: NOW,
    updatedAt: NOW
  }))
  settings.providerAccountOrder = { claude: ['current', 'next'] }
  const router = new ClaudeProfileRouter({
    getSettings: () => settings,
    dataRoot: root,
    userHome: root,
    env: {}
  })
  const home = router.systemDefaultHome()
  const nextHome = router.accountHome('next')
  const projects = join(home, 'projects')
  const transcriptPath = join(projects, 'fixture.jsonl')
  try {
    await mkdir(projects, { recursive: true })
    await mkdir(nextHome, { recursive: true })
    await writeFile(transcriptPath, '{}\n')
    await symlink(projects, join(nextHome, 'projects'), 'junction')
    for (const [id, loginHome] of [
      ['current', home],
      ['next', nextHome]
    ] as const) {
      await writeFile(
        claudeStateFile(loginHome, root),
        JSON.stringify({ oauthAccount: { emailAddress: `${id}@example.test` } })
      )
    }
    await writeFile(
      join(nextHome, '.credentials.json'),
      JSON.stringify({ claudeAiOauth: { accessToken: 'fixture-only' } })
    )
    installClaudeProfileRouter(router)
    await run({ home, transcriptPath, settings })
  } finally {
    installClaudeProfileRouter(undefined)
    await rm(root, { recursive: true, force: true })
  }
}

it('forecasts the first reset using the cut account’s shared System default quota', async () => {
  await withSharedClaudeLogin(async ({ home, transcriptPath, settings }) => {
    const accountHome = { variable: 'CLAUDE_CONFIG_DIR', path: home } as const
    const record = agentSessionRecordFixture({
      sessionId: 'cut-chat',
      accountHome,
      launchedAccount: { fence: 1, accountHome, accountId: 'current' }
    })
    const usage = indexAccountUsageObservations(sessionReading(null, 100, 5), [
      { accountId: 'next', rateLimits: sessionReading('next', 100, 2) }
    ])
    await expect(
      resolveNextAccount(
        { record, cut: { fence: 1, resetsAt: NOW + HOUR }, transcriptPath, launchEnv: {} },
        { settings: () => settings, rateLimits: { cachedAccountUsage: () => usage }, now: NOW }
      )
    ).resolves.toMatchObject({ kind: 'all-spent', firstBack: NOW + 2 * HOUR })
  })
})

it('checks the active account’s Fable window only for affected Fable chats', async () => {
  await withSharedClaudeLogin(async ({ home, transcriptPath, settings }) => {
    const active = sessionReading(null, 40, 1)
    active.fableWeekly = {
      usedPercent: 100,
      resetsAt: NOW + 5 * HOUR,
      windowMinutes: 10080,
      resetDescription: null
    }
    const next = sessionReading('next', 40, 2)
    next.fableWeekly = { ...active.fableWeekly, usedPercent: 40 }
    const usage = indexAccountUsageObservations(active, [{ accountId: 'next', rateLimits: next }])
    const deps = {
      settings: () => settings,
      rateLimits: { cachedAccountUsage: () => usage },
      now: NOW
    }
    const resolve = (model: string) =>
      resolveNextAccountForHost(
        {
          provider: 'claude',
          launchEnv: {},
          activeAccount: { id: 'current', home, coveredBySystemDefault: true },
          advances: [],
          affectedChats: [
            {
              record: agentSessionRecordFixture({
                sessionId: 'cut-chat',
                accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: home },
                options: { model }
              }),
              transcriptPath
            }
          ]
        },
        deps
      )
    await expect(resolve('claude-sonnet')).resolves.toEqual({ kind: 'not-exhausted' })
    await expect(resolve('claude-fable-5')).resolves.toMatchObject({
      kind: 'account',
      id: 'next',
      advance: { accountId: null, spentUntil: NOW + 5 * HOUR }
    })
  })
})
