import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { assertProjectAgentAccess } from './project-agent-access'
import type { AgentAccessPolicy } from '../../../shared/agent-accounts/access/agent-access-policy'

it('does not reject an opaque command after the last rule is removed during lookup', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'access-cleared-'))
  let policy: AgentAccessPolicy = { projects: { project: { agents: {} } }, accounts: {} }
  try {
    const store = {
      getSettings: () => ({ agentAccessPolicy: policy }),
      getRepos: () => [{ id: 'repo', path: cwd }],
      getProjects: () => {
        policy = { projects: {}, accounts: {} }
        return [{ id: 'project', sourceRepoIds: ['repo'] }]
      },
      getWorktreeMeta: () => ({})
    }
    await expect(
      assertProjectAgentAccess({
        store,
        cwd,
        agent: 'codex',
        command: 'codex --cd "$PROJECT"',
        shell: 'posix'
      })
    ).resolves.toBeUndefined()
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
})

it('applies a denying policy saved while project ownership is being resolved', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'access-revision-'))
  let policy: AgentAccessPolicy = {
    projects: { project: { agents: { claude: {} } } },
    accounts: {}
  }
  try {
    const store = {
      getSettings: () => ({ agentAccessPolicy: policy }),
      getRepos: () => [{ id: 'repo', path: cwd }],
      getProjects: () => {
        policy = { projects: { project: { agents: {} } }, accounts: {} }
        return [{ id: 'project', sourceRepoIds: ['repo'] }]
      },
      getWorktreeMeta: () => ({})
    }
    await expect(
      assertProjectAgentAccess({ store, cwd, agent: 'claude', identity: { accountId: 'saved' } })
    ).rejects.toMatchObject({ code: 'project_agent_access_denied' })
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
})
