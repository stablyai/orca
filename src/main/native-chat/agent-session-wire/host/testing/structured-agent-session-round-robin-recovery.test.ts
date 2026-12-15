import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { UsageLimitAccountHolds } from '../../recovery/structured-agent-session-usage-limit-account-hold'
import { agentSessionRecordFixture } from '../../../testing/agent-session-record-test-fixture'
import { installFakeAppEnvironment } from '../../../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { agentSessionFailureFact } from '../../../../../shared/agent-session/failures/agent-session-failure'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { automaticAccountSwitchAfter } from '../../../../../shared/settings/host-owned-settings'
import { ClaudeProfileRouter } from '../../../../claude-accounts/profiles/routing/claude-profile-router'
import { installClaudeProfileRouter } from '../../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { claudeStateFile } from '../../../../claude-accounts/sign-in/claude-account-folder'
import {
  createManagedAuth,
  createCodexAccountRecord,
  createCodexAuthJson
} from '../../../../codex-accounts/runtime-home/runtime-home-service-test-harness'
import {
  MANAGED_ACCOUNT_LANES,
  switchAccountAfterLimit
} from '../../../../providers/accounts/automatic-account-switch'
import type { AutomaticSwitchAdapter } from '../../../../providers/accounts/automatic-switch-adapter'
import { roundRobinPin } from '../../../../providers/accounts/round-robin'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD
} from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  appendFailedTurn,
  appendUsageLimitedTurn
} from './structured-agent-session-usage-limited-turn.test-fixture'

it('keeps per-chat launch attribution separate when a single sweep sees two limited Codex chats', async () => {
  const holds = new UsageLimitAccountHolds()
  const spent = { variable: 'CODEX_HOME', path: '/fixture/spent', roundRobinAccountId: 'spent' }
  const backup = { ...spent, path: '/fixture/backup', roundRobinAccountId: 'backup' }
  const getRecord = (sessionId: string) =>
    agentSessionRecordFixture({
      sessionId,
      provider: 'codex',
      accountHome: sessionId === 'moved' ? backup : spent,
      launchedAccount: { fence: 1, accountHome: spent }
    })
  const cut = { fence: 1, turnItemId: 'turn', turnEndedAt: NOW, resetsAt: NOW + 3600000 }
  for (const id of ['moved', 'waiting']) {
    await holds.attribute(
      id,
      { store: { getRecord }, launchAccountHome: async (record) => record.accountHome },
      cut,
      NOW + 1
    )
  }
  expect(holds.verdict('moved', cut, NOW + 1).resetsAt).toBe(NOW + 1)
  expect(holds.verdict('waiting', cut, NOW + 1).resetsAt).toBe(NOW + 3600000)
})

for (const provider of ['claude', 'codex'] as const) {
  it(`continues only the quota-limited ${provider} chat from its own pin once, preserving its thread and the desktop selection`, async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-pin-'))
    installFakeAppEnvironment({ getPath: () => root })
    let rig: QueuedMessageTestRig | undefined
    try {
      let settings = getDefaultSettings(root)
      const ids = ['desktop', 'spent', 'backup']
      const router = new ClaudeProfileRouter({
        getSettings: () => settings,
        dataRoot: root,
        userHome: root,
        env: {}
      })
      const claude = provider === 'claude'
      const homeOf = (id: string) =>
        claude ? router.accountHome(id) : join(root, 'codex-accounts', id, 'home')
      const home = {
        variable: claude ? 'CLAUDE_CONFIG_DIR' : 'CODEX_HOME',
        path: homeOf('spent'),
        roundRobinAccountId: 'spent'
      }
      const projects = join(root, 'projects')
      await mkdir(projects)
      if (claude) {
        installClaudeProfileRouter(router)
        settings.activeClaudeManagedAccountId = 'desktop'
        settings.activeClaudeManagedAccountIdsByRuntime = { host: 'desktop', wsl: {} }
        for (const id of ids) {
          const email = `${id}@example.test`
          settings.claudeManagedAccounts.push({
            id,
            email,
            authMethod: 'subscription-oauth',
            managedAuthPath: '',
            createdAt: NOW,
            lastAuthenticatedAt: NOW,
            updatedAt: NOW
          })
          const dir = homeOf(id)
          await mkdir(dir, { recursive: true })
          await writeFile(
            claudeStateFile(dir, root),
            JSON.stringify({ oauthAccount: { emailAddress: email } })
          )
          await writeFile(
            join(dir, '.credentials.json'),
            JSON.stringify({ claudeAiOauth: { accessToken: 'fixture-only' } })
          )
          await symlink(projects, join(dir, 'projects'), 'junction')
        }
      } else {
        settings.activeCodexManagedAccountId = 'desktop'
        settings.activeCodexManagedAccountIdsByRuntime = { host: 'desktop', wsl: {} }
        settings.codexManagedAccounts = ids.map((id) => {
          const email = `${id}@example.test`
          return createCodexAccountRecord(
            id,
            email,
            id,
            createManagedAuth(root, id, createCodexAuthJson(email, id, 'fixture'))
          )
        })
      }
      const folder = claude ? projects : join(home.path, 'sessions', '2026', '01', '01')
      await mkdir(folder, { recursive: true })
      const transcript = join(folder, `rollout-${THREAD}.jsonl`)
      await writeFile(transcript, '{}\n')
      const lane = MANAGED_ACCOUNT_LANES[provider]
      settings.roundRobinAccounts = { [provider]: { enabled: true, ids } }
      settings.automaticAccountSwitching = true
      let launchEnv: NodeJS.ProcessEnv = {}
      let version = 0
      const adapter: AutomaticSwitchAdapter = {
        provider,
        label: provider,
        after: () => automaticAccountSwitchAfter(settings, provider),
        idle: () => true,
        stateKey: () => String(version),
        switch: (request) =>
          switchAccountAfterLimit(
            { ...request, provider },
            {
              lane,
              settings: () => settings,
              saveState: (patch) => {
                settings = { ...settings, ...patch }
              },
              rateLimits: null,
              launchEnv: () => launchEnv,
              launchHome: async (record) => roundRobinPin(record) ?? null,
              transcript: async () => transcript,
              canPrepare: () => true,
              select: async (id) => {
                settings = {
                  ...settings,
                  activeClaudeManagedAccountIdsByRuntime: { host: id, wsl: {} },
                  activeCodexManagedAccountIdsByRuntime: { host: id, wsl: {} }
                }
                return { activeAccountId: id }
              },
              now: () => NOW + 1000
            }
          )
      }
      const pin = () => rig && roundRobinPin(rig.store.getRecord(SESSION)!)
      rig = await createQueuedMessageTestRig({
        ...(claude ? { agent: 'claude' as const } : {}),
        restartable: true,
        attach: { accountHome: home },
        acquiredAccountHome: () => pin() ?? home,
        now: () => NOW + 1000,
        hostDeps: { launchAccountHome: async (record) => roundRobinPin(record) ?? null },
        usageLimitAutoContinue: {
          isAccountSwitchingEnabled: () => true,
          isEnabled: () => true,
          isWorkspaceAsleep: () => false,
          subscribe: () => () => {},
          automaticSwitchAdapters: new Map([[provider, adapter]])
        }
      })
      const { host, store } = rig
      await eventually(() =>
        expect(host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
      )
      await host.setSessionTabVisibility(SESSION, true)
      const { journal } = await host.conversation(SESSION)
      const fence = store.getRecord(SESSION)!.lease.runtimeFence
      await appendFailedTurn(
        journal,
        { fence, name: 'ordinary' },
        agentSessionFailureFact('providerRejected')
      )
      await host.usageLimitContinue.tick()
      expect(pin()).toEqual(home)
      settings.automaticAccountSwitching = false
      const resetsAt = NOW + 3600000
      await appendUsageLimitedTurn(journal, { fence, resetsAt })
      await host.usageLimitContinue.tick()
      expect(pin()).toEqual(home)
      settings.automaticAccountSwitching = true
      settings.pausedAccounts = { [provider]: ['backup', 'desktop'] }
      await host.usageLimitContinue.tick()
      expect(pin()).toEqual(home)
      settings.pausedAccounts = {}
      launchEnv = { [home.variable]: homeOf('desktop') }
      version++
      await host.usageLimitContinue.tick()
      expect(pin()).toEqual(home)
      expect(rig.dispatch.mock.calls).toHaveLength(0)
      launchEnv = {}
      version++
      await host.usageLimitContinue.tick()
      const backup = { ...home, path: homeOf('backup'), roundRobinAccountId: 'backup' }
      expect(pin()).toEqual(backup)
      expect(settings.accountCooldowns?.[provider]).toEqual({ spent: resetsAt })
      expect(lane.hostId(settings)).toBe('desktop')
      const current = rig
      await eventually(() => {
        if (host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase === 'starting') {
          current.proveOpen()
        }
        expect(current.dispatch.mock.calls).toHaveLength(1)
      })
      const [{ clientMessageId }] = rig.dispatch.mock.calls[0]
      await rig.settleAccepted(clientMessageId, clientMessageId)
      await host.usageLimitContinue.tick()
      expect(rig.dispatch.mock.calls).toHaveLength(1)
      expect(store.getRecord(SESSION)?.launchedAccount?.accountHome).toMatchObject({
        path: backup.path
      })
      expect(store.getRecord(SESSION)?.providerHandleChain.at(-1)?.handle.nativeId).toBe(THREAD)
      host.usageLimitContinue.dispose()
      await rig.crashRestartHostFromDisk()
      expect(pin()).toEqual(backup)
      await rig.host.usageLimitContinue.tick()
      expect(rig.dispatch.mock.calls).toHaveLength(1)
    } finally {
      await rig?.dispose()
      installClaudeProfileRouter(undefined)
      await rm(root, { recursive: true, force: true })
    }
  })
}
