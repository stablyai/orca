import { agentAccessDenial } from '../../../shared/agent-accounts/access/agent-access-policy'
import { mkdtemp, mkdir, writeFile, symlink, unlink, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { isolateAccessSettings } from './project-agent-access-settings.test-fixture'
import type {
  ClaudeManagedAccount,
  CodexManagedAccount
} from '../../../shared/agent-accounts/managed-account-types'
import type { AgentAccessPolicy } from '../../../shared/agent-accounts/access/agent-access-policy'
import { assertProjectAgentAccess } from './project-agent-access'
import { projectAgentAccessScope, type AgentAccessScopeStore } from './project-agent-access-scope'
import { readAgentAccessFile } from './agent-access-settings-reader'

vi.mock('./agent-access-settings-reader', () => ({ readAgentAccessFile: vi.fn() }))

const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map((path) => rm(path, { recursive: true, force: true })))
})

async function catalog() {
  const root = await mkdtemp(join(tmpdir(), 'agent-access-'))
  roots.push(root)
  const alpha = join(root, 'alpha'),
    beta = join(root, 'beta')
  await Promise.all([mkdir(alpha), mkdir(beta)])
  const store: AgentAccessScopeStore = {
    getRepos: () => [
      { id: 'repo-a', path: alpha },
      { id: 'repo-b', path: beta },
      { id: 'remote-repo', path: alpha, executionHostId: 'runtime:another-host' }
    ],
    getProjects: () => [
      { id: 'alpha', sourceRepoIds: ['repo-a'] },
      { id: 'beta', sourceRepoIds: ['repo-b'] },
      { id: 'remote-project', sourceRepoIds: ['remote-repo'] }
    ],
    getWorktreeMeta: () => ({})
  }
  return { root, alpha, beta, store }
}

it('verifies credentials on the execution host instead of trusting the globally selected account', async () => {
  const { root, alpha, beta, store } = await catalog()
  await isolateAccessSettings(root)
  const profile = join(root, 'profile')
  await mkdir(profile)
  const account: ClaudeManagedAccount = {
    id: 'account-a',
    email: 'engineer@example.com',
    organizationUuid: 'org-a',
    managedAuthPath: profile,
    authMethod: 'subscription-oauth',
    createdAt: 0,
    updatedAt: 0,
    lastAuthenticatedAt: 0
  }
  const policy: AgentAccessPolicy = {
    projects: { 'remote-project': { agents: {} } },
    accounts: { claude: { 'account-a': ['alpha'] } }
  }
  const runtime = {
    ...store,
    getSettings: () => ({
      agentAccessPolicy: policy,
      claudeManagedAccounts: [account],
      activeClaudeManagedAccountId: 'another-selection'
    })
  }
  const env = {
    HOME: root,
    CLAUDE_CONFIG_DIR: profile,
    ANTHROPIC_API_KEY: undefined,
    ANTHROPIC_AUTH_TOKEN: undefined
  }
  await writeFile(
    join(profile, '.claude.json'),
    JSON.stringify({
      oauthAccount: { emailAddress: account.email, organizationUuid: account.organizationUuid }
    })
  )
  await expect(
    assertProjectAgentAccess({
      store: runtime,
      cwd: alpha,
      workspaceId: `repo-a::${alpha}`,
      agent: 'claude',
      env
    })
  ).resolves.toBeUndefined()
  await expect(
    assertProjectAgentAccess({
      store: runtime,
      cwd: beta,
      workspaceId: `repo-b::${beta}`,
      agent: 'claude',
      env
    })
  ).rejects.toThrow('restricted to other projects')
  await expect(
    assertProjectAgentAccess({ store: runtime, cwd: beta, agent: 'claude', env })
  ).rejects.toMatchObject({ code: 'project_agent_access_denied' })
  await expect(
    assertProjectAgentAccess({
      store: runtime,
      cwd: alpha,
      agent: 'claude',
      env: { ...env, ANTHROPIC_API_KEY: 'test-key' }
    })
  ).rejects.toThrow('could not be verified')
  await writeFile(
    join(profile, '.claude.json'),
    JSON.stringify({
      oauthAccount: { emailAddress: account.email, organizationUuid: 'different-org' }
    })
  )
  await expect(
    assertProjectAgentAccess({ store: runtime, cwd: alpha, agent: 'claude', env })
  ).rejects.toThrow('could not be verified')
})

it('cannot claim an allowed workspace while launching outside it, including through a symlink', async () => {
  const { root, alpha, beta, store } = await catalog()
  const alias = join(root, 'alias')
  await symlink(beta, alias, process.platform === 'win32' ? 'junction' : 'dir')
  await expect(projectAgentAccessScope(store, `repo-a::${alpha}`, alias)).rejects.toThrow(
    'outside the selected workspace'
  )
  expect((await projectAgentAccessScope(store, `repo-b::${alias}`, alias)).projectIds).toEqual([
    'beta'
  ])
})

it('inherits restrictions through child worktrees and folder workspaces', async () => {
  const { root, alpha, store } = await catalog()
  const child = join(root, 'child')
  await mkdir(child)
  const parentId = `repo-a::${alpha}`
  const childId = `child-repo::${child}`
  const inherited: AgentAccessScopeStore = {
    ...store,
    getWorktreeLineage: (id) => (id === childId ? { parentWorktreeId: parentId } : undefined),
    getFolderWorkspace: () => ({ folderPath: child, projectId: 'folder-project' }),
    getWorkspaceLineage: (id) =>
      id === 'folder:task' ? { parentWorkspaceKey: `worktree:${parentId}` } : undefined
  }
  expect((await projectAgentAccessScope(inherited, childId, child)).projectIds).toEqual(['alpha'])
  expect(
    (await projectAgentAccessScope({ ...inherited, getWorktreeLineage: undefined }, childId, child))
      .projectIds
  ).toEqual([])
  expect((await projectAgentAccessScope(inherited, 'folder:task', child)).projectIds).toEqual([
    'folder-project',
    'alpha'
  ])
  inherited.getWorkspaceLineage = () => ({ parentWorkspaceKey: 'folder:task' })
  await expect(projectAgentAccessScope(inherited, 'folder:task', child)).rejects.toThrow(
    'ancestry is inconsistent'
  )
})

it.each([
  'policy',
  'repository membership',
  'folder alias',
  'physical alias',
  'repository alias',
  'lineage',
  'presentation'
])(
  'rechecks %s changes during account verification without blocking unrelated edits',
  async (kind) => {
    const { root, alpha, beta, store } = await catalog()
    await isolateAccessSettings(root)
    const profile = join(root, 'profile')
    await mkdir(profile)
    const alias = join(root, 'alias')
    await symlink(
      kind === 'physical alias' ? beta : alpha,
      alias,
      process.platform === 'win32' ? 'junction' : 'dir'
    )
    await writeFile(
      join(profile, '.claude.json'),
      JSON.stringify({ oauthAccount: { emailAddress: 'engineer@example.org' } })
    )
    const policy: AgentAccessPolicy = {
      projects: kind === 'policy' ? {} : { 'new-project': { agents: {} } },
      accounts: { claude: { saved: ['alpha'] } }
    }
    const project = {
      id: 'new-project',
      displayName: 'Project',
      sourceRepoIds:
        kind === 'policy'
          ? ['repo-a']
          : kind === 'repository alias'
            ? ['alias-repo']
            : kind === 'folder alias'
              ? []
              : ['repo-b'],
      members:
        kind === 'folder alias' || kind === 'physical alias'
          ? [
              {
                id: 'folder',
                displayName: 'Folder',
                kind: 'folder' as const,
                sourcePath: kind === 'physical alias' ? alias : beta
              }
            ]
          : []
    }
    const repo = { id: 'alias-repo', path: beta }
    const workspaceId = `repo-a::${alpha}`
    let parentWorktreeId: string | undefined
    let presentation = 0
    const runtime = {
      ...store,
      getRepos: () => [...store.getRepos(), repo],
      getProjects: () => {
        project.displayName = `Project ${presentation++}`
        return [...store.getProjects!(), project]
      },
      getWorktreeLineage: (id: string) =>
        id === workspaceId && parentWorktreeId ? { parentWorktreeId } : undefined,
      getSettings: () => ({
        agentAccessPolicy: policy,
        claudeManagedAccounts: [
          {
            id: 'saved',
            email: 'engineer@example.org',
            managedAuthPath: profile,
            authMethod: 'subscription-oauth' as const,
            createdAt: 0,
            updatedAt: 0,
            lastAuthenticatedAt: 0
          }
        ]
      })
    }
    const reader = vi.mocked(readAgentAccessFile).getMockImplementation()
    if (!reader) {
      throw new Error('Synthetic settings reader is unavailable')
    }
    let changed = false
    vi.mocked(readAgentAccessFile).mockImplementation(async (file) => {
      const text = await reader(file)
      if (!changed && file === join(profile, '.claude.json')) {
        changed = true
        if (kind === 'policy') {
          policy.projects['new-project'] = { agents: {} }
        } else if (kind === 'repository membership') {
          project.sourceRepoIds.push('repo-a')
        } else if (kind === 'folder alias') {
          project.members[0].sourcePath = alias
        } else if (kind === 'physical alias') {
          await unlink(alias)
          await symlink(alpha, alias, process.platform === 'win32' ? 'junction' : 'dir')
        } else if (kind === 'repository alias') {
          repo.path = alias
        } else if (kind === 'lineage') {
          parentWorktreeId = `repo-b::${beta}`
        }
      }
      return text
    })
    const launch = assertProjectAgentAccess({
      store: runtime,
      workspaceId,
      cwd: alpha,
      agent: 'claude',
      env: { HOME: root, CLAUDE_CONFIG_DIR: profile }
    })
    await (kind === 'presentation'
      ? expect(launch).resolves.toBeUndefined()
      : expect(launch).rejects.toThrow('not allowed in this project'))
  }
)

it.each([true, false])(
  'verifies a newly matching project account allowlist (saved account allowed: %s)',
  async (allowed) => {
    const { root, alpha, store } = await catalog()
    await isolateAccessSettings(root)
    const profile = join(root, 'profile')
    await mkdir(profile)
    await writeFile(
      join(profile, '.claude.json'),
      JSON.stringify({ oauthAccount: { emailAddress: 'engineer@example.org' } })
    )
    const project = { id: 'restricted', sourceRepoIds: ['repo-b'] }
    const policy: AgentAccessPolicy = {
      projects: {
        restricted: { agents: { claude: { accountIds: [allowed ? 'saved' : 'other'] } } }
      },
      accounts: {}
    }
    let pending = true
    const runtime = {
      ...store,
      getProjects: () => {
        if (pending) {
          pending = false
          queueMicrotask(() => {
            project.sourceRepoIds = ['repo-a']
          })
        }
        return [...store.getProjects!(), project]
      },
      getSettings: () => ({
        agentAccessPolicy: policy,
        claudeManagedAccounts: [
          {
            id: 'saved',
            email: 'engineer@example.org',
            managedAuthPath: profile,
            authMethod: 'subscription-oauth' as const,
            createdAt: 0,
            updatedAt: 0,
            lastAuthenticatedAt: 0
          }
        ]
      })
    }
    const launch = assertProjectAgentAccess({
      store: runtime,
      cwd: alpha,
      agent: 'claude',
      env: { HOME: root, CLAUDE_CONFIG_DIR: profile }
    })
    await (allowed
      ? expect(launch).resolves.toBeUndefined()
      : expect(launch).rejects.toThrow('not allowed in this project'))
  }
)

it('allows a dynamic Codex prompt with only Claude account limits and retains applicable denials', async () => {
  const { alpha, store } = await catalog()
  const policy: AgentAccessPolicy = { projects: {}, accounts: { claude: { saved: ['alpha'] } } }
  const input = {
    store: { ...store, getSettings: () => ({ agentAccessPolicy: policy }) },
    cwd: alpha,
    agent: 'codex',
    command: 'codex -- "$PROMPT"',
    shell: 'posix' as const,
    env: {}
  }
  await expect(assertProjectAgentAccess(input)).resolves.toBeUndefined()
  policy.accounts.codex = { saved: ['alpha'] }
  await expect(assertProjectAgentAccess(input)).rejects.toMatchObject({
    code: 'project_agent_access_denied'
  })
  delete policy.accounts.codex
  policy.projects.alpha = { agents: {} }
  await expect(assertProjectAgentAccess(input)).rejects.toThrow('not allowed in this project')
})

it('rejects Codex API authentication and workspace mismatches even with cached subscription claims', async () => {
  const { root, alpha, store } = await catalog()
  await isolateAccessSettings(root)
  const home = join(root, 'codex')
  await mkdir(home)
  const account: CodexManagedAccount = {
    id: 'code-account',
    email: 'engineer@example.net',
    providerAccountId: 'provider-a',
    workspaceAccountId: 'workspace-a',
    managedHomePath: home,
    createdAt: 0,
    updatedAt: 0,
    lastAuthenticatedAt: 0
  }
  const policy: AgentAccessPolicy = {
    projects: { alpha: { agents: { codex: { accountIds: [account.id] } } } },
    accounts: {}
  }
  const runtime = {
    ...store,
    getSettings: () => ({ agentAccessPolicy: policy, codexManagedAccounts: [account] })
  }
  const payload = Buffer.from(
    JSON.stringify({
      email: account.email,
      'https://api.openai.com/auth': {
        chatgpt_account_id: 'provider-a',
        workspace_account_id: 'workspace-a'
      }
    })
  ).toString('base64url')
  const auth = { auth_mode: 'chatgpt', tokens: { id_token: `header.${payload}.signature` } }
  const launch = () =>
    assertProjectAgentAccess({
      store: runtime,
      cwd: alpha,
      agent: 'codex',
      env: { HOME: root, CODEX_HOME: home }
    })
  await writeFile(join(home, 'auth.json'), JSON.stringify(auth))
  await expect(launch()).resolves.toBeUndefined()
  await writeFile(
    join(home, 'auth.json'),
    JSON.stringify({ ...auth, auth_mode: 'apikey', OPENAI_API_KEY: 'test-key' })
  )
  await expect(launch()).rejects.toThrow('could not be verified')
  await writeFile(join(home, 'auth.json'), JSON.stringify(auth))
  account.workspaceAccountId = 'other-workspace'
  await expect(launch()).rejects.toThrow('could not be verified')
})

it('inherits plain folder ownership and enforces each ancestor without denying accounts allowed through a parent', async () => {
  const { alpha, beta, store } = await catalog()
  const folder = join(alpha, 'tasks')
  await mkdir(folder)
  const childId = `repo-b::${beta}`
  const inherited: AgentAccessScopeStore = {
    ...store,
    getFolderWorkspace: () => ({ folderPath: folder }),
    getWorkspaceLineage: (id: string) =>
      id.includes(childId) ? { parentWorkspaceKey: 'folder:parent' } : undefined
  }
  const scope = await projectAgentAccessScope(inherited, childId, beta)
  expect(scope).toEqual({ projectIds: ['beta', 'alpha'], ancestorProjectScopes: [['alpha']] })
  const policy = {
    projects: {},
    accounts: { claude: { onlyChild: ['beta'], throughParent: ['alpha'] } }
  }
  expect(agentAccessDenial({ policy, ...scope, agent: 'claude', accountId: 'onlyChild' })).toBe(
    'This agent account is restricted to other projects.'
  )
  expect(
    agentAccessDenial({ policy, ...scope, agent: 'claude', accountId: 'throughParent' })
  ).toBeNull()
})
