import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { claudeProfileMarkerPath } from '../claude-accounts/profiles/claude-profile-paths'
import {
  ClaudeProfileRouter,
  type ClaudeProfileRouterSettings
} from '../claude-accounts/profiles/routing/claude-profile-router'
import { installClaudeProfileRouter } from '../claude-accounts/profiles/routing/claude-profile-installed-router'
import {
  prepareClaudeLaunchAccount,
  withClaudeLaunchAccountPin
} from '../claude/structured/launch/claude-launch-account'
import { claudeNamingInvocation } from '../claude/conversation-naming/claude-naming-invocation'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import type { StructuredAgentLaunchSources } from '../runtime/agent-session/launch/structured-agent-launch-composition'
import { resolveStructuredClaudeAccountHomePath } from '../runtime/agent-session/environment/structured-agent-account-home'
import { CLAUDE_PROFILE_POINTER_ENV } from '../../shared/agent-accounts/claude/claude-profile-routing'
import type { WorkspaceLineage } from '../../shared/worktree/lineage-types'
import { resolveStructuredOpenCodeAccountHome } from '../opencode/accounts/opencode-structured-account-home'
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

const savedCodexAccount = (id: string) => ({
  id,
  email: `${id}@example.test`,
  managedHomePath: `/unused/${id}`,
  createdAt: 0,
  updatedAt: 0,
  lastAuthenticatedAt: 0
})

const roots: string[] = []
afterEach(() => {
  vi.restoreAllMocks()
  installClaudeProfileRouter(undefined)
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

  // Each provider reads its own saved accounts; a Claude id is no Codex or OpenCode account.
  const other = {
    ...sources,
    bots: () => [
      {
        id: 'b3',
        name: 'Mixed',
        folderWorkspaceId: 'work-home',
        accounts: { codex: 'cx', opencode: 'AB12', claude: 'work' }
      }
    ],
    settings: () => ({
      codexManagedAccounts: [
        { ...savedCodexAccount('cx') },
        { ...savedCodexAccount('in-wsl'), managedHomeRuntime: 'wsl' as const }
      ],
      openCodeAccountIds: ['ab12']
    })
  }
  expect(botSessionAccountId(other, 'codex', 'folder:work-home')).toBe('cx')
  expect(botSessionAccountId(other, 'opencode', 'folder:work-home')).toBe('AB12')
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  expect(botSessionAccountId(other, 'claude', 'folder:work-home')).toBeNull()
  vi.restoreAllMocks()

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

it("keeps a bot's Claude account on the default folder holding its login, whatever folder the launch env names", async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-bot-account-'))
  roots.push(root)
  const userHome = join(root, 'user')
  mkdirSync(userHome, { recursive: true })
  // `work` never signed in separately: the default folder holds its login.
  writeFileSync(
    join(userHome, '.claude.json'),
    JSON.stringify({ oauthAccount: { emailAddress: 'work@example.test' } })
  )
  const settings: ClaudeProfileRouterSettings = {
    claudeManagedAccounts: [savedAccount('personal'), savedAccount('work')],
    activeClaudeManagedAccountId: null,
    activeClaudeManagedAccountIdsByRuntime: undefined,
    agentStatusHooksEnabled: false,
    disabledTuiAgents: []
  }
  const router = new ClaudeProfileRouter({
    getSettings: () => settings,
    dataRoot: root,
    userHome,
    env: {}
  })
  installClaudeProfileRouter(router)
  const anotherAccountHome = join(root, 'another-account')
  const defaultHome = join(userHome, '.claude')

  const own: Record<string, string> = { CLAUDE_CONFIG_DIR: anotherAccountHome }
  expect(await prepareClaudeLaunchAccount(router, own, '/record', false, 'work')).toEqual({
    route: 'system',
    home: defaultHome,
    configDir: null
  })
  expect(own).toEqual({})
  expect(
    await withClaudeLaunchAccountPin(
      router,
      { CLAUDE_CONFIG_DIR: anotherAccountHome },
      '/record',
      false,
      'work'
    )
  ).toEqual({})
  const recordHome = (accountId?: string) =>
    resolveStructuredClaudeAccountHomePath({
      launchEnv: { CLAUDE_CONFIG_DIR: anotherAccountHome },
      wslDistro: null,
      purpose: 'identity',
      accountId,
      getClaudeConfigDirectory: () => null
    })
  expect(await recordHome('work')).toBe(defaultHome)

  // A chat with no account of its own still follows the folder its launch env names.
  expect(await recordHome()).toBe(anotherAccountHome)
  const selected: Record<string, string> = { CLAUDE_CONFIG_DIR: anotherAccountHome }
  expect((await prepareClaudeLaunchAccount(router, selected, '/record')).home).toBe(
    anotherAccountHome
  )
  expect(selected.CLAUDE_CONFIG_DIR).toBe(anotherAccountHome)
})

it("names a resting chat in its bot's Claude account, not the selected one", async () => {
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
    env: {}
  })
  mkdirSync(router.accountHome('personal'), { recursive: true })
  mkdirSync(router.accountHome('work'), { recursive: true })
  installClaudeProfileRouter(router)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: naming reads only these sources
  const sources = {
    resolveWorkspacePath: async () => root,
    resolveBaseEnvironment: async () => ({})
  } as unknown as StructuredAgentLaunchSources
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: naming reads only these fields
  const record = {
    sessionId: 'chat',
    location: { workspaceId: 'folder:work-home' },
    accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: router.accountHome('personal') }
  } as unknown as AgentSessionRecord
  const inputs = await claudeNamingInvocation(
    sources,
    () => [],
    () => ({ command: 'claude', prefixArgs: [] }),
    () => 'work'
  )(record)

  expect(inputs.home).toBe(router.accountHome('work'))
  expect(inputs.env.CLAUDE_CONFIG_DIR).toBe(router.accountHome('work'))
})

it('starts an OpenCode chat on its own saved account, or the selection once that account is gone', () => {
  const managedAccounts = {
    list: () => ({
      accounts: [
        { id: 'personal-id', label: 'Personal', integrations: [], createdAt: 0 },
        { id: 'work-id', label: 'Work', integrations: [], createdAt: 0 }
      ],
      activeAccountId: 'personal-id'
    }),
    restoreOriginalEnvironment: () => {},
    environmentForAccount: () => ({})
  }
  const locator = (accountId?: string) =>
    resolveStructuredOpenCodeAccountHome({ managedAccounts, accountId }).locator
  expect(locator('work-id')).toEqual({ kind: 'managed', managedProfileId: 'work-id' })
  expect(locator('removed-id')).toEqual({ kind: 'managed', managedProfileId: 'personal-id' })
  expect(locator()).toEqual({ kind: 'managed', managedProfileId: 'personal-id' })
})
