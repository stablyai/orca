import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { claudeProfileMarkerPath } from '../claude-accounts/profiles/claude-profile-paths'
import {
  ClaudeProfileRouter,
  type ClaudeProfileRouterSettings
} from '../claude-accounts/profiles/routing/claude-profile-router'
import { prepareClaudeLaunchAccount } from '../claude/structured/launch/claude-launch-account'
import { CLAUDE_PROFILE_POINTER_ENV } from '../../shared/agent-accounts/claude/claude-profile-routing'
import type { WorkspaceLineage } from '../../shared/worktree/lineage-types'
import { botSessionAccountId } from './bot-session-account'

const savedAccount = (id: string) => ({
  id,
  email: `${id}@example.test`,
  authMethod: 'subscription-oauth' as const,
  managedAuthPath: '/unused',
  createdAt: 0,
  updatedAt: 0,
  lastAuthenticatedAt: 0
})

const roots: string[] = []
afterEach(() => {
  vi.restoreAllMocks()
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

it("gives a bot's own account to its home and the worktrees under it, and the computer's once it is removed", () => {
  const underHome: WorkspaceLineage = {
    childWorkspaceKey: 'worktree:repo::/work/task',
    parentWorkspaceKey: 'folder:work-home',
    origin: 'orchestration',
    capture: { source: 'orchestration-context', confidence: 'explicit' },
    createdAt: 0
  }
  // A worker's own worker, and a lineage loop that reaches no home.
  const nested: WorkspaceLineage = {
    ...underHome,
    childWorkspaceKey: 'worktree:repo::/work/nested',
    parentWorkspaceKey: 'worktree:repo::/work/task'
  }
  const loopA: WorkspaceLineage = {
    ...underHome,
    childWorkspaceKey: 'worktree:repo::/loop/a',
    parentWorkspaceKey: 'worktree:repo::/loop/b'
  }
  const loopB: WorkspaceLineage = {
    ...underHome,
    childWorkspaceKey: 'worktree:repo::/loop/b',
    parentWorkspaceKey: 'worktree:repo::/loop/a'
  }
  const settings = { claudeManagedAccounts: [savedAccount('work'), savedAccount('personal')] }
  const sources = {
    bots: () => [
      { id: 'b1', name: 'Work', folderWorkspaceId: 'work-home', accounts: { claude: 'work' } },
      { id: 'b2', name: 'Plain', folderWorkspaceId: 'plain-home' }
    ],
    lineage: () =>
      Object.fromEntries(
        [underHome, nested, loopA, loopB].map((record) => [record.childWorkspaceKey, record])
      ),
    settings: () => settings
  }
  const account = (workspaceId: string) => botSessionAccountId(sources, 'claude', workspaceId)

  expect(account('folder:work-home')).toBe('work')
  expect(account('repo::/work/task')).toBe('work')
  expect(account('repo::/work/nested')).toBe('work')
  expect(account('repo::/loop/a')).toBeNull()
  expect(account('folder:plain-home')).toBeNull()
  expect(account('repo::/someone/else')).toBeNull()

  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  settings.claudeManagedAccounts = [savedAccount('personal')]
  expect(account('folder:work-home')).toBeNull()
  expect(account('folder:work-home')).toBeNull()
  expect(warn).toHaveBeenCalledTimes(1)
})

it("launches on the session's own Claude account whatever account is selected", async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-bot-account-'))
  roots.push(root)
  const settings: ClaudeProfileRouterSettings = {
    claudeManagedAccounts: [savedAccount('personal'), savedAccount('work')],
    activeClaudeManagedAccountId: 'personal',
    activeClaudeManagedAccountIdsByRuntime: undefined,
    agentStatusHooksEnabled: false,
    disabledTuiAgents: []
  }
  const router = new ClaudeProfileRouter({
    getSettings: () => settings,
    dataRoot: root,
    userHome: join(root, 'user'),
    env: {},
    runSetup: async ({ profile }) => {
      mkdirSync(profile.home, { recursive: true })
      writeFileSync(claudeProfileMarkerPath(profile), '{}')
      return { outcome: 'prepared', warnings: [], surfaces: {} }
    }
  })

  const own: Record<string, string> = {}
  expect(await prepareClaudeLaunchAccount(router, own, '/record', false, 'work')).toEqual({
    route: 'managed',
    accountId: 'work',
    home: router.accountHome('work')
  })
  expect(own.CLAUDE_CONFIG_DIR).toBe(router.accountHome('work'))
  expect(own[CLAUDE_PROFILE_POINTER_ENV]).toBeUndefined()

  const selected: Record<string, string> = {}
  expect(await prepareClaudeLaunchAccount(router, selected, '/record')).toMatchObject({
    route: 'managed',
    accountId: 'personal'
  })
  expect(selected.CLAUDE_CONFIG_DIR).toBe(router.accountHome('personal'))
  expect(selected[CLAUDE_PROFILE_POINTER_ENV]).toBe(router.pointerPath)
})
