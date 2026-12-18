import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import type {
  ClaudeManagedAccount,
  CodexManagedAccount
} from '../../../shared/agent-accounts/managed-account-types'
import { getDefaultSettings } from '../../../shared/topo-profiles/constants'
import { ClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-router'
import { claudeStateFile } from '../../claude-accounts/sign-in/claude-account-folder'
import {
  createManagedAuth,
  encodeJwtPart
} from '../../codex-accounts/runtime-home/runtime-home-service-test-harness'
import { readClaudeOAuthCredentials } from '../../rate-limits/providers/claude/claude-oauth-credentials'
import { claudeRecoveryLogin, hasCodexSubscription } from './next-account-sign-in'

vi.mock('../../rate-limits/providers/claude/claude-oauth-credentials', () => ({
  readClaudeOAuthCredentials: vi.fn()
}))

function subscription(workspaceAccountId: string): string {
  const idToken = [
    encodeJwtPart({ alg: 'none', typ: 'JWT' }),
    encodeJwtPart({
      email: 'work@example.test',
      'https://api.openai.com/auth': { workspace_account_id: workspaceAccountId }
    }),
    ''
  ].join('.')
  return JSON.stringify({
    auth_mode: 'chatgpt',
    tokens: {
      account_id: 'provider-a',
      access_token: 'fixture-access',
      refresh_token: 'fixture-refresh',
      id_token: idToken
    }
  })
}

it.each(['provider-a', null])(
  'admits only the saved workspace when the saved provider ID is %s',
  async (providerAccountId) => {
    const root = mkdtempSync(join(tmpdir(), 'topo-next-account-identity-'))
    installFakeAppEnvironment({ getPath: () => root })
    try {
      const account: CodexManagedAccount = {
        id: 'account-a',
        email: 'work@example.test',
        managedHomePath: createManagedAuth(root, 'account-a', subscription('workspace-expected')),
        providerAccountId,
        workspaceAccountId: 'workspace-expected',
        workspaceLabel: null,
        createdAt: 1,
        updatedAt: 1,
        lastAuthenticatedAt: 1
      }
      await expect(hasCodexSubscription(account, 1)).resolves.toBe(true)

      createManagedAuth(root, account.id, subscription('workspace-other'))
      await expect(hasCodexSubscription(account, 1)).resolves.toBe(false)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }
)

it('admits a System default login stored only in the launch override’s Keychain scope', async () => {
  const root = mkdtempSync(join(tmpdir(), 'topo-next-account-keychain-'))
  const scopedHome = join(root, 'launch-override')
  const settings = getDefaultSettings(root)
  const router = new ClaudeProfileRouter({
    getSettings: () => settings,
    dataRoot: root,
    userHome: root,
    env: { CLAUDE_CONFIG_DIR: join(root, 'configured-home') }
  })
  const account: ClaudeManagedAccount = {
    id: 'account-a',
    email: 'work@example.test',
    authMethod: 'subscription-oauth',
    managedAuthPath: '',
    createdAt: 1,
    updatedAt: 1,
    lastAuthenticatedAt: 1
  }
  try {
    mkdirSync(scopedHome)
    writeFileSync(
      claudeStateFile(scopedHome, root),
      JSON.stringify({ oauthAccount: { emailAddress: account.email } })
    )
    vi.mocked(readClaudeOAuthCredentials).mockImplementation(async (options) =>
      options?.keychainConfigDir === scopedHome
        ? { token: 'fixture-only', hasRefreshableCredentials: false, source: 'scoped-keychain' }
        : { token: null, hasRefreshableCredentials: false, source: 'none' }
    )

    const readLogin = claudeRecoveryLogin(router, { CLAUDE_CONFIG_DIR: ` ${scopedHome} ` })
    const login = await readLogin(account)
    expect(login).toMatchObject({ covered: true, home: scopedHome })
    expect(await login.checkLogin?.()).toBe(true)
  } finally {
    vi.mocked(readClaudeOAuthCredentials).mockReset()
    rmSync(root, { recursive: true, force: true })
  }
})
