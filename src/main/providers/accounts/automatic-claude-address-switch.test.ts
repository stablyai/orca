import { claudeSelectionApplier } from '../../claude-accounts/selection/claude-account-selection-sync'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it, expect, vi } from 'vitest'
import { MANAGED_ACCOUNT_LANES, switchAccountAfterLimit } from './automatic-account-switch'
import { indexAccountUsageObservations } from '../../../shared/agent-usage/rate-limits/account-usage-observations'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import { installClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { ClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-router'
import { claudeStateFile } from '../../claude-accounts/sign-in/claude-account-folder'
import { agentSessionRecordFixture } from '../../native-chat/testing/agent-session-record-test-fixture'
const NOW = 1_800_000_000_000
const HOUR = 3600000
it.each(['available', 'unknown'])(
  'continues the chat after a failed Claude address repair with %s usage on the next account',
  checkSwitch
)

async function checkSwitch(usage: string) {
  const root = mkdtempSync(join(tmpdir(), 'orca-switch-address-'))
  try {
    const ids = ['first', 'unwritable', 'idle']
    let settings = {
      ...getDefaultSettings(root),
      automaticAccountSwitching: true,
      claudeManagedAccounts: ids.map((id) => ({
        id,
        email: `${id}@example.test`,
        authMethod: 'subscription-oauth' as const,
        managedAuthPath: '',
        createdAt: NOW - HOUR,
        updatedAt: NOW - HOUR,
        lastAuthenticatedAt: NOW - HOUR
      })),
      activeClaudeManagedAccountId: 'first',
      activeClaudeManagedAccountIdsByRuntime: { host: 'first', wsl: {} },
      providerAccountOrder: { claude: ids }
    }
    const router = new ClaudeProfileRouter({
      getSettings: () => settings,
      dataRoot: root,
      userHome: root,
      env: {},
      runSetup: async (job) =>
        job.profile.accountId === 'unwritable' && job.addressOnly
          ? { outcome: 'refused', surfaces: { 'settings.json': 'failed' }, warnings: [] }
          : { outcome: 'prepared', surfaces: {}, warnings: [] }
    })
    installClaudeProfileRouter(router)
    const firstHome = router.accountHome('first')
    const projects = join(firstHome, 'projects')
    const transcriptPath = join(projects, 'session.jsonl')
    mkdirSync(projects, { recursive: true })
    writeFileSync(transcriptPath, '{}\n')
    for (const id of ids) {
      const folder = router.accountHome(id)
      mkdirSync(folder, { recursive: true })
      writeFileSync(
        claudeStateFile(folder, root),
        JSON.stringify({ oauthAccount: { emailAddress: `${id}@example.test` } })
      )
      writeFileSync(
        join(folder, '.credentials.json'),
        JSON.stringify({ claudeAiOauth: { accessToken: 'fixture-only' } })
      )
      if (id === 'unwritable') {
        writeFileSync(
          join(folder, 'settings.json'),
          JSON.stringify({ env: { ANTHROPIC_BASE_URL: 'https://example.invalid' } })
        )
      }
      if (id !== 'first') {
        symlinkSync(projects, join(folder, 'projects'), 'junction')
      }
    }
    const rateLimits = {
      cachedAccountUsage: vi.fn(() =>
        indexAccountUsageObservations<ProviderRateLimits>(
          null,
          ids
            .filter((id) => usage !== 'unknown' || id !== 'idle')
            .map((accountId) => ({
              accountId,
              rateLimits: {
                provider: 'claude',
                status: 'ok',
                updatedAt: NOW,
                error: null,
                session: {
                  usedPercent: accountId === 'first' ? 100 : 10,
                  windowMinutes: 300,
                  resetsAt: NOW + HOUR,
                  resetDescription: null
                },
                weekly: null,
                usageMetadata: { readingAccount: { accountId, runtime: 'host', wslDistro: null } }
              }
            }))
        )
      )
    }
    const apply = claudeSelectionApplier(
      () => ({
        syncForCurrentSelection: () => router.publish(),
        publishAll: () => router.publish()
      }),
      (patch) => {
        const id = patch.activeClaudeManagedAccountId
        if (id) {
          settings = {
            ...settings,
            activeClaudeManagedAccountId: id,
            activeClaudeManagedAccountIdsByRuntime: { host: id, wsl: {} }
          }
        }
      },
      () => {}
    )
    const attempts: string[] = []
    const home = { variable: 'CLAUDE_CONFIG_DIR' as const, path: firstHome }
    const runSwitch = (turnItemId: string, now: number) =>
      switchAccountAfterLimit(
        {
          provider: 'claude',
          cuts: [
            {
              id: 'chat-claude',
              record: agentSessionRecordFixture({
                sessionId: 'chat-claude',
                provider: 'claude',
                accountHome: home
              }),
              home,
              cut: {
                chain: 0,
                fence: 1,
                turnItemId,
                turnEndedAt: now - 1_000,
                resetsAt: now + HOUR
              }
            }
          ],
          isCurrent: () => true,
          commitAtCut: async (_cut, run) => run()
        },
        {
          lane: MANAGED_ACCOUNT_LANES.claude,
          settings: () => settings,
          saveState: (patch) => {
            settings = { ...settings, ...patch }
          },
          rateLimits,
          launchEnv: () => ({}),
          launchHome: async () => home,
          transcript: async () => transcriptPath,
          canPrepare: () => true,
          select: async (id, beforeCommit) => {
            beforeCommit(() => true)
            attempts.push(id)
            await apply(
              settings,
              { runtime: 'host' },
              {
                activeClaudeManagedAccountId: id,
                activeClaudeManagedAccountIdsByRuntime: { host: id, wsl: {} }
              }
            )
            return { activeAccountId: id }
          },
          now: () => now
        }
      )

    expect(await runSwitch('turn-1', NOW)).toMatchObject({
      movedTo: 'idle@example.test',
      handled: [{ id: 'chat-claude', cut: { turnItemId: 'turn-1' } }]
    })
    expect(attempts).toEqual(['unwritable', 'idle'])
    expect(settings.activeClaudeManagedAccountId).toBe('idle')
    expect(readFileSync(router.pointerPath, 'utf8')).toBe(router.accountHome('idle'))
    const continued = await router.prepareLaunch()
    expect(continued.configDir).toBe(router.accountHome('idle'))
    expect(readFileSync(join(continued.configDir, 'projects', 'session.jsonl'), 'utf8')).toBe(
      '{}\n'
    )
    expect(rateLimits.cachedAccountUsage).toHaveBeenCalledTimes(1)
  } finally {
    installClaudeProfileRouter(undefined)
    rmSync(root, { recursive: true, force: true })
  }
}
