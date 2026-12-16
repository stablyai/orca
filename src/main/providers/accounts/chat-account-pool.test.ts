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
  pooledClaudeAccount
} from '../../claude/structured/launch/claude-launch-account'
import { ChatAccountAssignments, resolveChatPoolAccount } from './chat-account-pool'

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
