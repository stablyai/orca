import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { ClaudeProfileRouter, type ClaudeProfileRouterSettings } from './claude-profile-router'
import { claudeStateFile } from '../../sign-in/claude-account-folder'
import { createClaudeProfileReport } from '../claude-profile-report'

const roots: string[] = []
afterEach(() => roots.splice(0).forEach((r) => rmSync(r, { recursive: true, force: true })))

function routerFor(savedEmail: string, folderEmail: string) {
  const root = mkdtempSync(join(tmpdir(), 'claude-router-'))
  roots.push(root)
  const settings: ClaudeProfileRouterSettings = {
    claudeManagedAccounts: [
      {
        id: 'acct1',
        email: savedEmail,
        organizationUuid: null,
        managedAuthPath: join(root, 'auth'),
        authMethod: 'subscription-oauth',
        createdAt: 0,
        updatedAt: 0,
        lastAuthenticatedAt: 0
      }
    ],
    activeClaudeManagedAccountId: 'acct1',
    agentStatusHooksEnabled: false,
    disabledTuiAgents: []
  }
  const router = new ClaudeProfileRouter({
    getSettings: () => settings,
    dataRoot: join(root, 'data'),
    userHome: root,
    env: {},
    runSetup: async () => ({ ...createClaudeProfileReport(), outcome: 'prepared' })
  })
  const home = router.accountHome('acct1')
  mkdirSync(home, { recursive: true })
  writeFileSync(
    claudeStateFile(home, root),
    JSON.stringify({ oauthAccount: { emailAddress: folderEmail } })
  )
  return router
}

it('refuses to launch when the account folder is signed in as another login', async () => {
  const router = routerFor('a@example.test', 'b@example.test')
  await expect(router.prepareLaunch()).rejects.toThrow(
    'added as a@example.test, but its folder is now signed in as b@example.test'
  )
  expect(router.terminalEnv().CLAUDE_CONFIG_DIR).toBeUndefined()
  expect(readFileSync(router.pointerPath, 'utf8')).toBe('login-mismatch')
  expect(router.accountLogin('acct1')?.email).toBe('b@example.test')
  expect(router.accountUsagePreparation('acct1').provenance).toBe('profile:acct1')
})
