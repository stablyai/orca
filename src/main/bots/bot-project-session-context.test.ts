import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { projectHostSetupProjectionFromRepos } from '../../shared/project/host-setup/project-host-setup-projection'
import type { Repo } from '../../shared/repository/repo-types'
import { makeTestBot } from './bot.test-fixture'
import { appendBotBoundProjectInstructions } from './bot-project-session-context'

it('does not discover local AGENTS.md when a second host owns the same repo ID', async ({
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
    loadProjectAgentsMd: true,
    chatSessionId: 'home'
  })
  const instructions = () =>
    appendBotBoundProjectInstructions(
      'base',
      bot,
      {
        getBots: () => [bot],
        getRepo: (id) => repos.find((entry) => entry.id === id),
        getRepos: () => repos,
        getProjects: () => [...projects],
        getProjectHostSetups: () => [...setups]
      },
      {
        sessionId: 'home',
        location: {
          workspaceId: 'folder:w1',
          workspaceKind: 'folder',
          executionHostId: 'local',
          wslDistro: null
        }
      }
    )

  expect(await instructions()).toContain('local-only guidance')
  repos.push({ ...repo, executionHostId: 'ssh:other' })
  expect(await instructions()).not.toContain('local-only guidance')
})
