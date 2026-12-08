import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { projectAgentAccessScope } from './project-agent-access-scope'
import { assertProjectAgentAccess } from './project-agent-access'

it('resolves physical and floating identities while retaining account restrictions and refusing unknown IDs', async () => {
  const root = await mkdtemp(join(tmpdir(), 'access-identities-'))
  try {
    const cwd = join(root, 'project'),
      outside = join(root, 'outside'),
      home = join(root, 'profile')
    await Promise.all([mkdir(cwd), mkdir(outside), mkdir(home)])
    await writeFile(
      join(home, '.claude.json'),
      JSON.stringify({ oauthAccount: { emailAddress: 'engineer@example.org' } })
    )
    const store = {
      getRepos: () => [{ id: 'repo', path: cwd }],
      getProjects: () => [{ id: 'project', sourceRepoIds: ['repo'] }],
      getWorktreeMeta: () => ({}),
      getFolderWorkspace: (id: string) => (id === 'home' ? { folderPath: cwd } : null),
      getSettings: () => ({
        claudeManagedAccounts: [
          {
            id: 'saved',
            email: 'engineer@example.org',
            authMethod: 'subscription-oauth' as const,
            managedAuthPath: home,
            createdAt: 0,
            updatedAt: 0,
            lastAuthenticatedAt: 0
          }
        ],
        agentAccessPolicy: {
          projects: { project: { agents: { claude: {} } } },
          accounts: { claude: { saved: ['project'] } }
        }
      })
    }
    for (const id of [
      'folder:home',
      'id:folder:home',
      'person:home:bot:account',
      'global-floating-terminal'
    ]) {
      expect(await projectAgentAccessScope(store, id, cwd)).toEqual({
        projectIds: ['project'],
        ancestorProjectScopes: []
      })
    }
    expect(await projectAgentAccessScope(store, 'global-floating-terminal', outside)).toEqual({
      projectIds: [],
      ancestorProjectScopes: []
    })
    await expect(projectAgentAccessScope(store, 'unknown', cwd)).rejects.toThrow('ownership')
    await expect(
      projectAgentAccessScope(store, 'person:home:bot:account', outside)
    ).rejects.toThrow('outside')
    const input = {
      store,
      agent: 'claude',
      cwd,
      workspaceId: 'global-floating-terminal',
      env: { HOME: root, CLAUDE_CONFIG_DIR: home }
    }
    await expect(assertProjectAgentAccess(input)).resolves.toBeUndefined()
    await expect(
      assertProjectAgentAccess({ ...input, agent: 'codex', cwd: outside })
    ).resolves.toBeUndefined()
    await expect(assertProjectAgentAccess({ ...input, agent: 'codex' })).rejects.toThrow(
      'not allowed'
    )
    await expect(assertProjectAgentAccess({ ...input, cwd: outside })).rejects.toThrow('restricted')
    for (const settings of [
      { env: { ANTHROPIC_API_KEY: 'synthetic' } },
      { apiKeyHelper: 'false' }
    ]) {
      await writeFile(join(home, 'settings.json'), JSON.stringify(settings))
      await expect(assertProjectAgentAccess(input)).rejects.toThrow('could not be verified')
    }
    await writeFile(join(home, 'settings.json'), '{}')
    await mkdir(join(cwd, '.claude'))
    await writeFile(
      join(cwd, '.claude', 'settings.local.json'),
      JSON.stringify({ apiKeyHelper: 'false' })
    )
    await expect(assertProjectAgentAccess(input)).rejects.toThrow('could not be verified')
    await rm(join(cwd, '.claude'), { recursive: true })
    await expect(assertProjectAgentAccess(input)).resolves.toBeUndefined()
    await expect(assertProjectAgentAccess({ ...input, wsl: true })).rejects.toThrow(
      'could not be verified'
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
