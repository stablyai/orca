import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Project } from '../../../shared/project/project-types'
import type { Repo } from '../../../shared/repository/repo-types'
import type { AgentAccessPolicy } from '../../../shared/agent-accounts/access/agent-access-policy'
import { isolateAccessSettings } from './project-agent-access-settings.test-fixture'

export async function accountAccessConfigFixture() {
  const root = await mkdtemp(join(tmpdir(), 'access-config-'))
  await isolateAccessSettings(root)
  const cwd = join(root, 'project'),
    claude = join(root, 'claude'),
    codex = join(root, 'codex')
  await Promise.all([cwd, claude, codex].map((path) => mkdir(path)))
  await writeFile(
    join(claude, '.claude.json'),
    JSON.stringify({ oauthAccount: { emailAddress: 'engineer@example.org' } })
  )
  const payload = Buffer.from(JSON.stringify({ email: 'engineer@example.org' })).toString(
    'base64url'
  )
  await writeFile(
    join(codex, 'auth.json'),
    JSON.stringify({ auth_mode: 'chatgpt', tokens: { id_token: `header.${payload}.signature` } })
  )
  const policy: AgentAccessPolicy = {
    projects: {
      project: {
        agents: { claude: { accountIds: ['claude-saved'] }, codex: { accountIds: ['codex-saved'] } }
      }
    },
    accounts: {}
  }
  const settings = {
    agentAccessPolicy: policy,
    claudeManagedAccounts: [
      {
        id: 'claude-saved',
        email: 'engineer@example.org',
        authMethod: 'subscription-oauth' as const,
        managedAuthPath: claude,
        createdAt: 0,
        updatedAt: 0,
        lastAuthenticatedAt: 0
      }
    ],
    codexManagedAccounts: [
      {
        id: 'codex-saved',
        email: 'engineer@example.org',
        managedHomePath: codex,
        createdAt: 0,
        updatedAt: 0,
        lastAuthenticatedAt: 0
      }
    ]
  }
  const project: Project = {
    id: 'project',
    displayName: 'Project',
    badgeColor: 'default',
    sourceRepoIds: ['repo'],
    createdAt: 0,
    updatedAt: 0,
    config: { envVars: {} }
  }
  const repo: Repo = {
    id: 'repo',
    path: cwd,
    displayName: 'Repository',
    badgeColor: 'default',
    addedAt: 0,
    agentWorkspaceTrust: 'agent-asks'
  }
  const store = {
    getSettings: () => settings,
    getRepos: () => [repo],
    getRepo: () => repo,
    getProjects: () => [project],
    getProjectHostSetups: () => [{ repoId: 'repo', projectId: 'project' }],
    getFolderWorkspace: () => undefined,
    getWorktreeMeta: () => ({})
  }
  return {
    root,
    cwd,
    claude,
    codex,
    settings,
    project,
    store,
    env: { HOME: root, CLAUDE_CONFIG_DIR: claude, CODEX_HOME: codex },
    dispose: () => rm(root, { recursive: true, force: true })
  }
}
