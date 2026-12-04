import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { automaticAccountSwitchAfter } from '../../../../../shared/settings/host-owned-settings'
import { indexAccountUsageObservations } from '../../../../../shared/agent-usage/rate-limits/account-usage-observations'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { ClaudeProfileRouter } from '../../../../claude-accounts/profiles/routing/claude-profile-router'
import { installClaudeProfileRouter } from '../../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { claudeStateFile } from '../../../../claude-accounts/sign-in/claude-account-folder'
import { switchAccountAfterLimit } from '../../../../providers/accounts/automatic-account-switch'
import { applyAutomaticAccountSwitchSettingsUpdate } from '../../../../persistence/applying-settings/automatic-account-switch-settings-update'
import { readSavedUsageLimitCut } from '../../recovery/structured-agent-session-usage-limit-chain'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION
} from './structured-agent-session-host-test-data.test-fixture'
import { createQueuedMessageTestRig } from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import { appendUsageLimitedTurn } from './structured-agent-session-usage-limited-turn.test-fixture'

const RESET = NOW + 60_000

function reading(accountId: string, usedPercent: number): ProviderRateLimits {
  return {
    provider: 'claude',
    status: 'ok',
    session: { usedPercent, resetsAt: RESET, resetDescription: null, windowMinutes: 300 },
    weekly: null,
    updatedAt: NOW,
    error: null,
    usageMetadata: { readingAccount: { accountId, runtime: 'host', wslDistro: null } }
  }
}

it.each(['new evidence', 'restart', 'Stop', 'experiment off', 'setting off'] as const)(
  'keeps the correct outcome when a pending quota cut sees %s',
  async (outcome) => {
    const root = await mkdtemp(join(tmpdir(), 'orca-auto-switch-'))
    let settings = getDefaultSettings(root)
    const ids = ['current', 'later', 'next']
    settings.claudeManagedAccounts = ids.map((id) => ({
      id,
      email: `${id}@example.test`,
      authMethod: 'subscription-oauth',
      managedAuthPath: '',
      createdAt: NOW,
      lastAuthenticatedAt: NOW,
      updatedAt: NOW
    }))
    settings.activeClaudeManagedAccountId = 'current'
    settings.activeClaudeManagedAccountIdsByRuntime = { host: 'current', wsl: {} }
    settings.providerAccountOrder = { claude: ['current', 'next', 'later'] }
    const router = new ClaudeProfileRouter({
      getSettings: () => settings,
      dataRoot: root,
      userHome: root,
      env: {}
    })
    const home = { variable: 'CLAUDE_CONFIG_DIR', path: router.accountHome('current') }
    const projects = join(home.path, 'projects')
    const transcriptPath = join(projects, 'test.jsonl')
    const exhausted = reading('current', 100)
    let observations = indexAccountUsageObservations(exhausted, [])
    const switches: string[] = []
    let accountQueueIdle = true
    let transcriptReads = 0
    let now = NOW + 1
    let evidenceChanged: (() => void) | undefined
    let rig: Awaited<ReturnType<typeof createQueuedMessageTestRig>> | undefined
    try {
      await mkdir(projects, { recursive: true })
      await writeFile(transcriptPath, '{}\n')
      for (const id of ids) {
        const folder = router.accountHome(id)
        await mkdir(folder, { recursive: true })
        await writeFile(
          claudeStateFile(folder, root),
          JSON.stringify({ oauthAccount: { emailAddress: `${id}@example.test` } })
        )
        await writeFile(
          join(folder, '.credentials.json'),
          JSON.stringify({ claudeAiOauth: { accessToken: 'fixture-only' } })
        )
        if (id !== 'current') {
          await symlink(projects, join(folder, 'projects'), 'junction')
        }
      }
      installClaudeProfileRouter(router)
      rig = await createQueuedMessageTestRig({
        agent: 'claude',
        attach: { accountHome: home },
        acquiredAccountHome: () => home,
        now: () => now,
        usageLimitAutoContinue: {
          isAccountSwitchingEnabled: () => settings.experimentalAccountSwitching === true,
          isEnabled: () => false,
          isWorkspaceAsleep: () => false,
          subscribe: () => () => {},
          subscribeSwitchEvidence: (changed) => {
            evidenceChanged = () => changed('claude')
            return () => {
              evidenceChanged = undefined
            }
          },
          automaticSwitchAfter: (provider) => automaticAccountSwitchAfter(settings, provider),
          switchAccountAfterLimit: ({ provider, ...request }) =>
            provider === 'antigravity'
              ? Promise.resolve(undefined)
              : switchAccountAfterLimit(
                  { ...request, provider },
                  {
                    settings: () => settings,
                    saveHistory: (automaticAccountSwitchHistory) => {
                      settings = { ...settings, automaticAccountSwitchHistory }
                    },
                    rateLimits: {
                      usageReading: () => exhausted,
                      cachedAccountUsage: () => observations
                    },
                    launchEnv: () => ({}),
                    launchHome: async () => home,
                    accountUsage: async () => ({
                      scope: home.path,
                      account: { key: home.path, read: () => exhausted, refresh: () => false }
                    }),
                    transcript: async () => {
                      transcriptReads += 1
                      return transcriptPath
                    },
                    canPrepare: () => accountQueueIdle,
                    select: async (id, beforeCommit) => {
                      beforeCommit(() => true)
                      switches.push(id)
                      return { activeAccountId: id }
                    },
                    now: () => now
                  }
                )
        }
      })
      const { host: originalHost, store } = rig
      await eventually(() =>
        expect(originalHost.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe(
          'ready'
        )
      )
      await originalHost.setSessionTabVisibility(SESSION, true)
      const { journal } = await originalHost.conversation(SESSION)
      await appendUsageLimitedTurn(journal, {
        resetsAt: RESET,
        fence: store.getRecord(SESSION)!.lease.runtimeFence
      })
      originalHost.usageLimitContinue.dispose()
      await rig.restartHostProcess()
      const { host } = rig
      const cut = await readSavedUsageLimitCut(
        host.collaboratorsForTests().deps.journalDatabase,
        SESSION
      )
      expect(cut).toMatchObject({ resetsAt: RESET })

      await host.usageLimitContinue.tick()
      expect(automaticAccountSwitchAfter(settings, 'codex')).toBe(Infinity)
      settings = { ...settings, experimentalAccountSwitching: true }
      await host.usageLimitContinue.tick()
      expect(switches).toEqual([])
      settings = {
        ...settings,
        experimentalAccountSwitching: false,
        automaticAccountSwitching: { acceptedAt: NOW - 1 }
      }
      await host.usageLimitContinue.tick()
      expect(switches).toEqual([])
      expect(transcriptReads).toBe(0)
      settings = { ...settings, experimentalAccountSwitching: true }
      settings = { ...settings, automaticAccountSwitching: { acceptedAt: 0 } }
      await host.usageLimitContinue.tick()
      settings = { ...settings, automaticAccountSwitching: { acceptedAt: NOW + 1 } }
      await host.usageLimitContinue.tick()
      expect(switches).toEqual([])

      accountQueueIdle = false
      settings = { ...settings, automaticAccountSwitching: { acceptedAt: NOW - 1 } }
      expect(automaticAccountSwitchAfter(settings, 'codex')).toBe(NOW - 2)
      await host.usageLimitContinue.tick()
      expect(transcriptReads).toBe(0)
      accountQueueIdle = true
      now += 16_000
      await host.usageLimitContinue.tick()
      expect(switches).toEqual([])
      expect(transcriptReads).toBe(1)
      expect(settings.automaticAccountSwitchHistory?.claude).toBeUndefined()
      if (outcome === 'restart') {
        host.usageLimitContinue.dispose()
        await rig.restartHostProcess()
      } else if (outcome === 'Stop') {
        await host.usageLimitContinue.cancel({
          sessionId: SESSION,
          turnItemId: cut!.turnItemId,
          resetsAt: RESET
        })
      } else if (outcome === 'experiment off' || outcome === 'setting off') {
        const update = (requested: Partial<typeof settings>) => {
          const applied = { ...requested }
          const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
          try {
            applyAutomaticAccountSwitchSettingsUpdate(settings, requested, applied)
          } finally {
            clock.mockRestore()
          }
          settings = { ...settings, ...applied }
        }
        if (outcome === 'experiment off') {
          update({ experimentalAccountSwitching: false })
          update({ experimentalAccountSwitching: true })
          expect(settings.automaticAccountSwitchHistory?.claude?.through).toBe(now)
        } else {
          update({ automaticAccountSwitching: null })
          update({ automaticAccountSwitching: { acceptedAt: now } })
        }
      }
      observations = indexAccountUsageObservations(exhausted, [
        { accountId: 'later', rateLimits: reading('later', 30) },
        { accountId: 'next', rateLimits: reading('next', 20) }
      ])
      if (outcome === 'new evidence') {
        evidenceChanged?.()
        await eventually(() => expect(switches).toEqual(['next']))
      } else {
        await rig.host.usageLimitContinue.tick()
      }
      // The selected source remains A here: a later sweep cannot spend the same cut again.
      await rig.host.usageLimitContinue.tick()
      if (outcome === 'new evidence' || outcome === 'restart') {
        expect(switches).toEqual(['next'])
        expect(transcriptReads).toBe(2)
        expect(settings.automaticAccountSwitchHistory?.claude).toEqual({
          through: NOW,
          advances: [{ accountId: 'current', spentUntil: RESET, exhaustedAt: NOW }]
        })
      } else {
        expect(switches).toEqual([])
        expect(transcriptReads).toBe(1)
      }
    } finally {
      await rig?.dispose()
      installClaudeProfileRouter(undefined)
      await rm(root, { recursive: true, force: true })
    }
  }
)
