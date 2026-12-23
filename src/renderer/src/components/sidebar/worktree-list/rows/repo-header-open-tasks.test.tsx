// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DropdownMenu } from '@/components/ui/dropdown-menu'
import { useAppStore } from '@/store'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { RepoHeaderProjectActionsMenuContent } from './RepoHeaderProjectActionsMenuContent'
import type { RepoHeaderProjectActions } from './repo-header-project-actions'
import { resolveRepoTasksSource, resolveRepoTasksTarget } from './repo-header-open-tasks'

afterEach(() => {
  cleanup()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

function makeRepo(overrides: Partial<Repo> = {}): Repo {
  return {
    id: 'repo-1',
    path: '/repos/orca',
    displayName: 'orca',
    badgeColor: '#6366f1',
    addedAt: 100,
    ...overrides
  }
}

function makeActions(overrides: Partial<RepoHeaderProjectActions> = {}): RepoHeaderProjectActions {
  return {
    getWorktreeVisibilityDefaults: () => undefined,
    onOpenRepoSettings: vi.fn(),
    onOpenWorktreeVisibility: vi.fn(),
    onCreateGroupFromRepo: vi.fn(),
    onMoveProjectToGroup: vi.fn(),
    onRemoveProjectFromGroup: vi.fn(),
    onRemoveProject: vi.fn(),
    onCreateForRepo: vi.fn(),
    ...overrides
  }
}

describe('resolveRepoTasksTarget', () => {
  it('returns the repo itself when it is an eligible git repo with a known or pending remote', () => {
    const knownRemoteRepo = makeRepo({
      id: 'repo-known',
      gitRemoteIdentity: {
        canonicalKey: 'github.com/stablyai/orca',
        remoteName: 'origin',
        remoteUrl: 'https://github.com/stablyai/orca.git'
      }
    })
    const pendingRemoteRepo = makeRepo({
      id: 'repo-pending',
      gitRemoteIdentity: undefined
    })

    expect(resolveRepoTasksTarget(knownRemoteRepo)).toBe(knownRemoteRepo)
    expect(resolveRepoTasksTarget(pendingRemoteRepo)).toBe(pendingRemoteRepo)
  })

  it('falls back to an eligible host twin from hostRepos preferring local over remote', () => {
    const localOnlyRepo = makeRepo({
      id: 'repo-local-only',
      gitRemoteIdentity: null
    })
    const remoteTwin = makeRepo({
      id: 'repo-ssh-twin',
      executionHostId: 'ssh:box',
      addedAt: 50,
      gitRemoteIdentity: {
        canonicalKey: 'github.com/stablyai/orca',
        remoteName: 'origin',
        remoteUrl: 'git@github.com:stablyai/orca.git'
      }
    })
    const localTwin = makeRepo({
      id: 'repo-local-twin',
      executionHostId: 'local',
      addedAt: 200,
      gitRemoteIdentity: {
        canonicalKey: 'github.com/stablyai/orca',
        remoteName: 'origin',
        remoteUrl: 'https://github.com/stablyai/orca.git'
      }
    })

    const hostRepos = new Map<string, Repo>([
      ['ssh:box', remoteTwin],
      ['local', localTwin]
    ])
    expect(resolveRepoTasksTarget(localOnlyRepo, hostRepos)).toBe(localTwin)
  })

  it('returns null for folder workspaces and local-only git repos with probed-absent remotes', () => {
    const folderRepo = makeRepo({
      id: 'folder-1',
      kind: 'folder',
      gitRemoteIdentity: undefined
    })
    const localOnlyRepo = makeRepo({
      id: 'repo-no-remote',
      gitRemoteIdentity: null
    })

    expect(resolveRepoTasksTarget(folderRepo)).toBeNull()
    expect(resolveRepoTasksTarget(localOnlyRepo)).toBeNull()
  })
})

describe('resolveRepoTasksSource', () => {
  it('picks github for github.com, github subdomains, and fork upstream repos even when default is linear', () => {
    const githubRepo = makeRepo({
      gitRemoteIdentity: {
        canonicalKey: 'github.com/stablyai/orca',
        remoteName: 'origin',
        remoteUrl: 'https://github.com/stablyai/orca.git'
      }
    })
    const ghesSubdomainRepo = makeRepo({
      gitRemoteIdentity: {
        canonicalKey: 'enterprise.github.com/org/app',
        remoteName: 'origin',
        remoteUrl: 'https://enterprise.github.com/org/app.git'
      }
    })
    const forkRepo = makeRepo({
      gitRemoteIdentity: {
        canonicalKey: 'git.company.com/me/orca',
        remoteName: 'origin',
        remoteUrl: 'https://git.company.com/me/orca.git'
      },
      upstream: { owner: 'stablyai', repo: 'orca' }
    })

    expect(
      resolveRepoTasksSource(githubRepo, { defaultTaskSource: 'linear', gitlabInstalled: true })
    ).toBe('github')
    expect(
      resolveRepoTasksSource(ghesSubdomainRepo, {
        defaultTaskSource: 'linear',
        gitlabInstalled: true
      })
    ).toBe('github')
    expect(
      resolveRepoTasksSource(forkRepo, { defaultTaskSource: 'linear', gitlabInstalled: true })
    ).toBe('github')
  })

  it('picks github for supported GHES host names without upstream even when default is gitlab', () => {
    const ghesHosts = [
      'github.company.com',
      'github-ent.company.com',
      'ghe.company.com',
      'ghe-corp.example.com',
      'enterprise.github.com'
    ]
    for (const host of ghesHosts) {
      const repo = makeRepo({
        gitRemoteIdentity: {
          canonicalKey: `${host}/org/app`,
          remoteName: 'origin',
          remoteUrl: `https://${host}/org/app.git`
        }
      })
      expect(
        resolveRepoTasksSource(repo, { defaultTaskSource: 'gitlab', gitlabInstalled: true })
      ).toBe('github')
    }

    const genericGitRepo = makeRepo({
      gitRemoteIdentity: {
        canonicalKey: 'git.company.com/org/app',
        remoteName: 'origin',
        remoteUrl: 'https://git.company.com/org/app.git'
      }
    })
    expect(
      resolveRepoTasksSource(genericGitRepo, { defaultTaskSource: 'gitlab', gitlabInstalled: true })
    ).toBeUndefined()
  })

  it('picks gitlab for gitlab hosts only when gitlabInstalled is true', () => {
    const gitlabComRepo = makeRepo({
      gitRemoteIdentity: {
        canonicalKey: 'gitlab.com/group/project',
        remoteName: 'origin',
        remoteUrl: 'https://gitlab.com/group/project.git'
      }
    })
    const selfHostedGitLabRepo = makeRepo({
      gitRemoteIdentity: {
        canonicalKey: 'gitlab.internal.example/team/service',
        remoteName: 'origin',
        remoteUrl: 'https://gitlab.internal.example/team/service.git'
      }
    })

    expect(
      resolveRepoTasksSource(gitlabComRepo, { defaultTaskSource: 'github', gitlabInstalled: true })
    ).toBe('gitlab')
    expect(
      resolveRepoTasksSource(selfHostedGitLabRepo, {
        defaultTaskSource: 'linear',
        gitlabInstalled: true
      })
    ).toBe('gitlab')
    expect(
      resolveRepoTasksSource(gitlabComRepo, { defaultTaskSource: 'github', gitlabInstalled: false })
    ).toBeUndefined()
  })

  it('picks jira when defaultJiraProject is configured and remote is neither github nor installed gitlab', () => {
    const jiraRepo = makeRepo({
      gitRemoteIdentity: {
        canonicalKey: 'git.company.com/team/service',
        remoteName: 'origin',
        remoteUrl: 'https://git.company.com/team/service.git'
      },
      defaultJiraProject: { id: '10001', key: 'ORCA', name: 'Orca', siteId: 'site-1' }
    })

    expect(
      resolveRepoTasksSource(jiraRepo, { defaultTaskSource: 'linear', gitlabInstalled: false })
    ).toBe('jira')
  })

  it('falls back to github when defaultTaskSource is linear, and preserves repo-scoped defaults on custom hosts', () => {
    const customRepo = makeRepo({
      gitRemoteIdentity: {
        canonicalKey: 'git.company.com/team/service',
        remoteName: 'origin',
        remoteUrl: 'https://git.company.com/team/service.git'
      }
    })

    expect(
      resolveRepoTasksSource(customRepo, { defaultTaskSource: 'linear', gitlabInstalled: false })
    ).toBe('github')
    expect(
      resolveRepoTasksSource(customRepo, { defaultTaskSource: 'github', gitlabInstalled: false })
    ).toBeUndefined()
    expect(
      resolveRepoTasksSource(customRepo, { defaultTaskSource: 'gitlab', gitlabInstalled: true })
    ).toBeUndefined()
    expect(
      resolveRepoTasksSource(customRepo, { defaultTaskSource: undefined, gitlabInstalled: false })
    ).toBeUndefined()
  })
})

describe('RepoHeaderProjectActionsMenuContent Open Tasks item', () => {
  it('renders Open Tasks for eligible git repos and opens Tasks scoped to that repo and provider', () => {
    const openTaskPage = vi.fn()
    useAppStore.setState({ openTaskPage })
    const repo = makeRepo({
      id: 'repo-gh',
      gitRemoteIdentity: {
        canonicalKey: 'github.com/stablyai/orca',
        remoteName: 'origin',
        remoteUrl: 'https://github.com/stablyai/orca.git'
      }
    })

    render(
      <DropdownMenu open>
        <RepoHeaderProjectActionsMenuContent
          repo={repo}
          label={repo.displayName}
          projectGroups={[]}
          actions={makeActions()}
          resolvedWindowEntries={null}
        />
      </DropdownMenu>
    )

    const menuItem = screen.getByRole('menuitem', { name: 'Open Tasks' })
    fireEvent.click(menuItem)

    expect(openTaskPage).toHaveBeenCalledTimes(1)
    expect(openTaskPage).toHaveBeenCalledWith({
      preselectedRepoId: 'repo-gh',
      replaceRepoSelection: true,
      taskSource: 'github'
    })
  })

  it('omits Open Tasks for non-git folder workspaces', () => {
    const folderRepo = makeRepo({
      id: 'folder-only',
      kind: 'folder',
      displayName: 'notes'
    })

    render(
      <DropdownMenu open>
        <RepoHeaderProjectActionsMenuContent
          repo={folderRepo}
          label={folderRepo.displayName}
          projectGroups={[]}
          actions={makeActions()}
          resolvedWindowEntries={null}
        />
      </DropdownMenu>
    )

    expect(screen.queryByRole('menuitem', { name: 'Open Tasks' })).toBeNull()
  })
})
