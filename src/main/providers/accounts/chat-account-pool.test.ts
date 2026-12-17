import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import { ClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-router'
import { installClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { claudeStateFile } from '../../claude-accounts/sign-in/claude-account-folder'
import { agentSessionRecordFixture } from '../../native-chat/testing/agent-session-record-test-fixture'
import {
  applyClaudePoolHome,
  assertClaudePoolSubscriptionEnv,
  pooledClaudeAccount
} from '../../claude/structured/launch/claude-launch-account'
import { mergeChatAccountRouting } from '../../../shared/agent-accounts/native-chat-account-routing'
import type { AgentSessionLaunchedAccount } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { hostSwitchCuts } from './automatic-switch-source-recording'
import { ChatAccountUnavailableError } from './chat-account-unavailable'
import {
  ChatAccountAssignments,
  chatPoolIdentity,
  chatPoolUsageHome,
  resolveChatPoolAccount
} from './chat-account-pool'

it('rejects a mismatched Claude profile and never publishes the fallback as the host selection', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-pool-claude-'))
  const settings = getDefaultSettings(root)
  settings.claudeManagedAccounts = ['a', 'b'].map((id) => ({
    id,
    email: `${id}@example.test`,
    authMethod: 'subscription-oauth',
    managedAuthPath: '',
    createdAt: 1,
    updatedAt: 1,
    lastAuthenticatedAt: 1
  }))
  settings.activeClaudeManagedAccountId = 'a'
  settings.activeClaudeManagedAccountIdsByRuntime = { host: 'a', wsl: {} }
  const router = new ClaudeProfileRouter({
    getSettings: () => settings,
    dataRoot: root,
    userHome: root,
    env: {}
  })
  installClaudeProfileRouter(router)
  try {
    for (const account of settings.claudeManagedAccounts) {
      const home = router.accountHome(account.id)
      mkdirSync(home, { recursive: true })
      writeFileSync(
        claudeStateFile(home, root),
        JSON.stringify({ oauthAccount: { emailAddress: 'b@example.test' } })
      )
      writeFileSync(
        join(home, '.credentials.json'),
        JSON.stringify({ claudeAiOauth: { accessToken: 'fixture-only' } })
      )
    }
    const input = {
      provider: 'claude' as const,
      record: agentSessionRecordFixture({ sessionId: 'chat' }),
      settings,
      assignments: new ChatAccountAssignments(),
      launchEnv: {},
      observations: undefined,
      launching: true
    }
    await expect(
      resolveChatPoolAccount({ ...input, policy: { mode: 'pin', pin: 'a' } })
    ).rejects.toThrow('pinned account')
    const result = await resolveChatPoolAccount({ ...input, policy: { mode: 'sequential' } })
    const recipe = pooledClaudeAccount({ ...result, route: 'managed' })
    expect(recipe).toEqual({ route: 'managed', accountId: 'b', home: router.accountHome('b') })
    const env = { CLAUDE_CONFIG_DIR: router.accountHome('a') }
    applyClaudePoolHome(router, env, result.home.path)
    expect(env.CLAUDE_CONFIG_DIR).toBe(router.accountHome('b'))
    expect(router.selectedProfile()?.accountId).toBe('a')
  } finally {
    installClaudeProfileRouter(undefined)
    rmSync(root, { recursive: true, force: true })
  }
})

it.each([
  [{ ANTHROPIC_AUTH_TOKEN: 'project-token' }, false],
  [{ ANTHROPIC_CUSTOM_HEADERS: 'Authorization: Bearer x' }, false],
  [{ CLAUDE_CODE_USE_BEDROCK: '1' }, false],
  [{ CLAUDE_CODE_USE_FOUNDRY: 'true' }, false],
  [{ CLAUDE_CODE_USE_BEDROCK: '0', CLAUDE_CODE_USE_VERTEX: 'false' }, true],
  [{ PROJECT_SETTING: 'x' }, true]
])('launches a routed Claude chat on %j only under a subscription', async (env, allowed) => {
  const check = assertClaudePoolSubscriptionEnv('/repo', env)
  await (allowed
    ? expect(check).resolves.toBeUndefined()
    : expect(check).rejects.toThrow('subscription'))
})

it('rejects a differently cased credential where env names ignore case', async () => {
  const env = { anthropic_api_key: 'key' }
  await expect(assertClaudePoolSubscriptionEnv('/repo', env, 'win32')).rejects.toThrow()
  await expect(assertClaudePoolSubscriptionEnv('/repo', env, 'linux')).resolves.toBeUndefined()
})

it('applies a stale window edit without losing choices saved since', () => {
  const stored = {
    codex: { mode: 'spread' as const, pins: { one: 'a', two: 'b' } },
    claude: { mode: 'sequential' as const }
  }
  expect(mergeChatAccountRouting(stored, { codex: { pins: { three: 'c' } } })).toEqual({
    codex: { mode: 'spread', pins: { one: 'a', two: 'b', three: 'c' } },
    claude: { mode: 'sequential' }
  })
  expect(mergeChatAccountRouting(stored, { codex: { mode: 'selected' } }).codex).toEqual({
    mode: 'selected',
    pins: { one: 'a', two: 'b' }
  })
  expect(mergeChatAccountRouting(stored, { codex: { pins: { one: '' } } }).codex).toEqual({
    mode: 'spread',
    pins: { two: 'b' }
  })
})

it('keeps a routed launch limit off the host after its pin is removed', () => {
  const settings = getDefaultSettings('/seeded')
  const home = { variable: 'CODEX_HOME', path: '/seeded/a' }
  const cut = (launchedAccount: AgentSessionLaunchedAccount) => ({
    id: 'chat',
    record: agentSessionRecordFixture({ provider: 'codex', sessionId: 'chat', launchedAccount }),
    cut: { chain: 0, fence: 3, turnItemId: 'turn', turnEndedAt: 1 },
    home
  })
  const launched = { fence: 3, accountHome: home, route: 'managed' as const, accountId: 'a' }
  const routed = cut({ ...launched, chatRouted: true })
  const followed = cut(launched)
  expect(hostSwitchCuts([routed, followed], settings, 'codex')).toEqual([followed])
})

it('shows the last account when the pool is exhausted, but never another account for a pin', async () => {
  const settings = getDefaultSettings('/seeded')
  settings.automaticAccountSwitching = true
  settings.codexManagedAccounts = ['a', 'b'].map((id) => ({
    id,
    email: `${id}@example.test`,
    managedHomePath: `/seeded/${id}`,
    createdAt: 1,
    updatedAt: 1,
    lastAuthenticatedAt: 1
  }))
  const home = { variable: 'CODEX_HOME', path: '/seeded/a' }
  const record = agentSessionRecordFixture({
    provider: 'codex',
    sessionId: 'chat',
    launchedAccount: { fence: 3, accountHome: home, route: 'managed', accountId: 'a' }
  })
  const exhausted = async () => {
    throw new ChatAccountUnavailableError()
  }
  const read = () => {
    const identify = chatPoolIdentity(settings, record)
    return identify && chatPoolUsageHome(settings, record, identify, exhausted)
  }
  settings.nativeChatAccountRouting = { codex: { mode: 'sequential' } }
  expect(await read()).toEqual({ accountId: 'a', home })
  settings.nativeChatAccountRouting = { codex: { pins: { chat: 'b' } } }
  expect(await read()).toBeNull()
})
