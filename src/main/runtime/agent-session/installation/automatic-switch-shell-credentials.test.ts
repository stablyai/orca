import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { ClaudeAccountService } from '../../../claude-accounts/service'
import { installClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { ClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-router'
import { claudeStateFile } from '../../../claude-accounts/sign-in/claude-account-folder'
import { CLAUDE_NON_SUBSCRIPTION_ENV } from '../../../claude/structured/lifecycle/claude-structured-acquisition-message'
import type * as loginShell from '../../../shell-environment/login-shell-environment'
import { createHostAutomaticSwitchAdapters } from './automatic-switch-host-adapters'

const shell = vi.hoisted((): { env: Record<string, string> } => ({ env: {} }))
vi.mock('../../../shell-environment/login-shell-environment', async (original) => ({
  ...(await original<typeof loginShell>()),
  captureLoginShellEnvironment: async () => ({ status: 'captured', env: shell.env })
}))

const NOW = Date.UTC(2026, 0, 1)

it.each([
  [{ ANTHROPIC_BASE_URL: 'https://gateway.example' }, {}, 'a'],
  [{ ANTHROPIC_API_KEY: 'sk-fixture' }, {}, 'a'],
  [{ ANTHROPIC_API_KEY: 'sk-fixture' }, { nativeChatInheritShellEnvironment: false }, 'b'],
  // A launch on a saved account drops the shell's subscription token.
  [{ CLAUDE_CODE_OAUTH_TOKEN: 'fixture' }, {}, 'b'],
  [{ CLAUDE_CONFIG_DIR: '/elsewhere' }, {}, 'b'],
  [{ AWS_BEARER_TOKEN_BEDROCK: 'fixture' }, {}, 'b'],
  [{ AWS_BEARER_TOKEN_BEDROCK: 'fixture', CLAUDE_CODE_USE_BEDROCK: '1' }, {}, 'a'],
  [{ ANTHROPIC_BASE_URL: 'https://api.anthropic.com' }, {}, 'b']
])(
  'with %j in the login shell and settings %j, a Claude limit leaves account %s selected',
  async (shellEnv, chatSettings, selected) => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW })
    const root = mkdtempSync(join(tmpdir(), 'orca-switch-shell-'))
    shell.env = { HOME: root, PATH: '', ...shellEnv }
    for (const name of CLAUDE_NON_SUBSCRIPTION_ENV) {
      vi.stubEnv(name, undefined)
    }
    onTestFinished(() => {
      vi.useRealTimers()
      vi.unstubAllEnvs()
      installClaudeProfileRouter(undefined)
      rmSync(root, { recursive: true, force: true })
    })
    let settings = {
      ...getDefaultSettings(root),
      automaticAccountSwitching: true,
      ...chatSettings,
      claudeManagedAccounts: ['a', 'b'].map((id) => ({
        id,
        email: `${id}@example.test`,
        managedAuthPath: '',
        authMethod: 'subscription-oauth' as const,
        createdAt: 1,
        updatedAt: 1,
        lastAuthenticatedAt: 1
      })),
      activeClaudeManagedAccountId: 'a',
      activeClaudeManagedAccountIdsByRuntime: { host: 'a', wsl: {} }
    }
    const store = {
      getSettings: () => settings,
      updateSettings: (patch: object) => void (settings = { ...settings, ...patch }),
      flushPendingOrThrowAsync: async () => {}
    }
    const router = new ClaudeProfileRouter({
      getSettings: store.getSettings,
      dataRoot: root,
      userHome: root,
      env: {}
    })
    installClaudeProfileRouter(router)
    for (const { id, email } of settings.claudeManagedAccounts) {
      const folder = router.accountHome(id)
      mkdirSync(folder, { recursive: true })
      writeFileSync(
        claudeStateFile(folder, root),
        JSON.stringify({ oauthAccount: { emailAddress: email } })
      )
      writeFileSync(
        join(folder, '.credentials.json'),
        JSON.stringify({ claudeAiOauth: { accessToken: 'fixture' } })
      )
    }
    const home = { variable: 'CLAUDE_CONFIG_DIR' as const, path: router.accountHome('a') }
    const select = async (id: string, beforeCommit: (stillIdle: () => boolean) => void) => {
      beforeCommit(() => true)
      store.updateSettings({
        activeClaudeManagedAccountId: id,
        activeClaudeManagedAccountIdsByRuntime: { host: id, wsl: {} }
      })
      return { accounts: [], activeAccountId: id, activeAccountIdsByRuntime: { host: id, wsl: {} } }
    }
    const adapters = createHostAutomaticSwitchAdapters({
      settings: store.getSettings,
      isAgyHost: () => false,
      stateKey: () => '',
      cooldownKeys: () => [],
      hostAccountSelection: () =>
        Object.assign(Object.create(ClaudeAccountService.prototype), {
          accountMutationIdle: () => true,
          selectHostAccountIfIdle: select
        }),
      usageRateLimits: () => null,
      structuredAgentLaunchEnv: () => ({}),
      launchHome: async () => home,
      hostLaunchHome: async () => home,
      resolveWorkspacePath: async () => root,
      requireStore: () => store,
      onAntigravityAccountSwitched: async () => ({}),
      terminalRuntime: {
        ptysById: new Map(),
        ptyController: () => null,
        restartedClaudePanes: new Map(),
        getClaudeSelectionEpoch: () => 0,
        agyTerminalNotes: new Map(),
        agyPanePlans: async () => {},
        handleByPtyId: new Map(),
        claudeAgentTeams: { holdsHandle: () => false },
        accounts: {
          getClaudeAccountsSnapshot: () => ({
            accounts: [],
            activeAccountId: null,
            activeAccountIdsByRuntime: { host: null, wsl: {} }
          })
        },
        store: () => undefined,
        isReattachedPty: () => false,
        paneOfPty: () => ({ paneKey: null }),
        listClaudePanes: () => [],
        snapshotAgyHostPtys: () => [],
        claudePaneOf: () => null,
        getAgentStatusRowsForPane: () => [],
        agyTerminalOf: () => null,
        agyInFront: async () => false,
        forgetAgyInvocation: () => {},
        codexPaneAccount: () => null
      }
    })
    await adapters.get('claude')!.switch({
      provider: 'claude',
      hostId: 'local',
      cuts: [
        {
          id: 'chat',
          home,
          launchedAccountId: 'a',
          sourceProof: { kind: 'managed', accountId: 'a' },
          cut: { turnItemId: 't', turnEndedAt: NOW - 1, resetsAt: NOW + 3_600_000, chain: 0 }
        }
      ],
      isCurrent: () => true,
      commitAtCut: (_cut, run) => run()
    })
    expect(settings.activeClaudeManagedAccountId).toBe(selected)
  }
)
