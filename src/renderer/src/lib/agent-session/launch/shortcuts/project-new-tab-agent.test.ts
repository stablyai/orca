import { expect, it } from 'vitest'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { projectHostSetupProjectionFromRepos } from '../../../../../../shared/project/host-setup/project-host-setup-projection'
import { projectNewTabAgentForHost } from './project-new-tab-agent'

it('uses the launch host when two project registrations share a repository ID', () => {
  const local: Repo = {
    id: 'shared',
    path: '/checkout',
    displayName: 'local',
    badgeColor: '#fff',
    addedAt: 1,
    upstream: { owner: 'acme', repo: 'local' }
  }
  const repos: Repo[] = [
    local,
    { ...local, executionHostId: 'runtime:remote', upstream: { owner: 'acme', repo: 'remote' } }
  ]
  const { setups, projects } = projectHostSetupProjectionFromRepos(repos)
  const state = {
    repos,
    projectHostSetups: setups,
    projects: projects.map((project) => ({
      ...project,
      config: {
        agentDefaults: { newTabAgent: project.id === 'github:acme/local' ? 'claude' : 'codex' }
      }
    }))
  }

  expect(projectNewTabAgentForHost(state, 'shared::/checkout', 'local')).toBe('claude')
  expect(projectNewTabAgentForHost(state, 'shared::/checkout', 'runtime:remote')).toBe('codex')
})
