import fs, { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { projectHostSetupProjectionFromRepos } from '../../shared/project/host-setup/project-host-setup-projection'
import type { Repo } from '../../shared/repository/repo-types'
import { readBoundedProjectInstructions } from './bot-project-agents-md'
import { makeTestBot } from './bot.test-fixture'
import { appendBotBoundProjectInstructions } from './bot-project-session-context'

it('only delivers discovered AGENTS.md while the same local repository remains trusted and unambiguous', async ({
  onTestFinished
}) => {
  const path = await mkdtemp(join(tmpdir(), 'orca-bot-instructions-'))
  onTestFinished(() => rm(path, { recursive: true, force: true }))
  await writeFile(join(path, 'AGENTS.md'), 'local-only guidance')
  const repo: Repo = {
    id: 'api',
    path,
    kind: 'git',
    displayName: 'API',
    badgeColor: '#737373',
    addedAt: 1
  }
  const repos = [repo]
  const { projects, setups } = projectHostSetupProjectionFromRepos(repos)
  const bot = makeTestBot({
    projectId: projects[0].id,
    loadProjectAgentsMd: { projectId: projects[0].id, repoId: 'api', path, addedAt: 1 },
    chatSessionId: 'home'
  })
  const instructions = () =>
    appendBotBoundProjectInstructions(
      'base',
      bot,
      () => ({
        getBots: () => [bot],
        getRepo: (id) => repos.find((entry) => entry.id === id),
        getRepos: () => repos,
        getProjects: () => [...projects],
        getProjectHostSetups: () => [...setups]
      }),
      {
        sessionId: 'home',
        providerHandleChain: [],
        location: {
          workspaceId: 'folder:w1',
          workspaceKind: 'folder',
          executionHostId: 'local',
          wslDistro: null
        }
      }
    )

  expect(await instructions()).toContain('local-only guidance')
  // Re-registering a checkout under the same project and repo IDs needs fresh consent.
  repo.addedAt = 2
  expect(await instructions()).not.toContain('local-only guidance')
  repo.addedAt = 1
  const pending = instructions()
  repo.agentWorkspaceTrust = 'agent-asks'
  const guidance = await pending
  expect(guidance).toContain('## Bound Project')
  expect(guidance).toContain(path)
  expect(guidance).not.toContain('local-only guidance')
  delete repo.agentWorkspaceTrust
  repos.push({ ...repo, executionHostId: 'ssh:other' })
  expect(await instructions()).not.toContain('local-only guidance')
})

it('rejects a file handle whose identity differs from the inspected project file', async ({
  onTestFinished
}) => {
  const root = await mkdtemp(join(tmpdir(), 'orca-bot-handle-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  await writeFile(join(root, 'AGENTS.md'), 'project guidance')
  await writeFile(join(root, 'other.md'), 'different fixture')
  const handle = await fs.open(join(root, 'other.md'), 'r')
  const open = vi.spyOn(fs, 'open').mockResolvedValueOnce(handle)
  try {
    expect(await readBoundedProjectInstructions(root, 'AGENTS.md', false)).toBeNull()
    expect(handle.fd).toBe(-1)
  } finally {
    open.mockRestore()
    await handle.close()
  }
})
