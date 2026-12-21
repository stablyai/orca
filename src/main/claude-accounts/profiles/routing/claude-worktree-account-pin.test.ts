import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { CLAUDE_PROFILE_POINTER_ENV } from '../../../../shared/agent-accounts/claude/claude-profile-routing'
import type { ClaudeManagedAccount } from '../../../../shared/agent-accounts/managed-account-types'
import {
  installClaudeProfileRouter,
  withClaudeProfileTerminalEnvAfterPin
} from './claude-profile-installed-router'
import { ClaudeProfileRouter, type ClaudeProfileRouterSettings } from './claude-profile-router'

const account = (id: string): ClaudeManagedAccount => ({
  id,
  email: `${id}@example.invalid`,
  managedAuthPath: `/unused/${id}`,
  managedAuthRuntime: 'host',
  authMethod: 'subscription-oauth',
  createdAt: 1,
  updatedAt: 1,
  lastAuthenticatedAt: 1
})

describe('pinned worktree pointers (#9496)', () => {
  const roots: string[] = []
  afterEach(() => {
    installClaudeProfileRouter(undefined)
    roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true }))
  })

  it('hands a spawn its pointer only once the pointer names the current pin', async () => {
    const root = mkdtempSync(join(tmpdir(), 'orca-pin-pointer-'))
    roots.push(root)
    const settings: ClaudeProfileRouterSettings = {
      claudeManagedAccounts: [account('a'), account('b')],
      activeClaudeManagedAccountId: null,
      claudeAccountPinsByWorktree: { 'repo::wt': 'a' },
      disabledTuiAgents: [],
      agentStatusHooksEnabled: false
    }
    const router = new ClaudeProfileRouter({
      dataRoot: join(root, 'data'),
      userHome: join(root, 'home'),
      env: {},
      getSettings: () => settings,
      runSetup: async () => ({ outcome: 'refused', surfaces: {}, warnings: [] })
    })
    installClaudeProfileRouter(router)
    const spawnPointer = async (): Promise<string> => {
      const env = await withClaudeProfileTerminalEnvAfterPin({}, { runtime: 'host' }, 'repo::wt')
      return readFileSync(env[CLAUDE_PROFILE_POINTER_ENV] ?? '', 'utf8')
    }

    expect(await spawnPointer()).toBe(router.describe('a').home)

    // Re-pinned to b and straight back to a while b's publication is still in flight.
    settings.claudeAccountPinsByWorktree = { 'repo::wt': 'b' }
    const toB = router.pinnedPointers.publishAll()
    settings.claudeAccountPinsByWorktree = { 'repo::wt': 'a' }
    expect(await spawnPointer()).toBe(router.describe('a').home)
    await toB
    // The older pin's write never lands over the one a spawn already read.
    expect(readFileSync(router.pinnedPointers.path('repo::wt'), 'utf8')).toBe(
      router.describe('a').home
    )
  })
})
