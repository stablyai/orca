import { describe, expect, it } from 'vitest'
import type { LocalWindowsRuntimePreference } from '../../../shared/execution-host/project-runtime-preference'
import type { Project } from '../../../shared/project/project-types'
import type { Repo } from '../../../shared/repository/repo-types'
import { composeWorktreeId } from '../../../shared/worktree/id'
import {
  createProjectRuntimeGitRouter,
  type ProjectRuntimeGitRouterFs,
  type ProjectRuntimeGitRouterStore
} from './project-runtime-git-router'

const NOOP_FS: ProjectRuntimeGitRouterFs = {
  readDotGit: () => null,
  realpath: () => null,
  automountRoots: () => []
}

function makeRepo(id: string, path: string): Repo {
  return { id, path, displayName: id, badgeColor: '#000000', addedAt: 0, kind: 'git' }
}

function makeProject(
  id: string,
  sourceRepoIds: string[],
  localWindowsRuntimePreference?: LocalWindowsRuntimePreference
): Project {
  return {
    id,
    displayName: id,
    badgeColor: '#000000',
    sourceRepoIds,
    localWindowsRuntimePreference,
    createdAt: 0,
    updatedAt: 0
  }
}

function createRouter(state: {
  repos: Repo[]
  projects: Project[]
  worktreeMeta?: Record<string, unknown>
  settings?: ReturnType<ProjectRuntimeGitRouterStore['getSettings']>
}) {
  return createProjectRuntimeGitRouter(
    {
      getRepos: () => state.repos,
      getProjects: () => state.projects,
      getSettings: () => state.settings ?? {},
      getAllWorktreeMeta: () => state.worktreeMeta ?? {}
    },
    NOOP_FS
  )
}

describe('createProjectRuntimeGitRouter path-index lookup', () => {
  it('routes a nested worktree inside another project to its own runtime', () => {
    const parent = makeRepo('parent', 'C:\\code\\parent')
    const child = makeRepo('child', 'C:\\code\\child')
    const hostChild = makeRepo('host-child', 'C:\\code\\host-child')
    const nestedWslWt = 'C:\\code\\parent\\worktrees\\child-wt'
    const nestedHostWt = 'C:\\code\\parent\\worktrees\\host-wt'
    const router = createRouter({
      repos: [parent, child, hostChild],
      projects: [
        makeProject('p-parent', [parent.id], { kind: 'wsl', distro: 'Ubuntu' }),
        makeProject('p-child', [child.id], { kind: 'wsl', distro: 'Debian' }),
        makeProject('p-host', [hostChild.id], { kind: 'windows-host' })
      ],
      worktreeMeta: {
        [composeWorktreeId(child.id, nestedWslWt)]: {},
        [composeWorktreeId(hostChild.id, nestedHostWt)]: {}
      }
    })

    expect(router('C:\\code\\parent\\src')).toBe('Ubuntu')
    expect(router(`${nestedWslWt}\\src`)).toBe('Debian')
    expect(router(`${nestedHostWt}\\src`)).toBeUndefined()
  })

  it('matches children under a POSIX root project and terminates cleanly when unmapped', () => {
    const posixRoot = makeRepo('root', '/')
    const mapped = createRouter({
      repos: [posixRoot],
      projects: [makeProject('p-root', [posixRoot.id], { kind: 'wsl', distro: 'Ubuntu' })]
    })

    expect(mapped('/')).toBe('Ubuntu')
    expect(mapped('/a')).toBe('Ubuntu')
    expect(mapped('/repo/sub')).toBe('Ubuntu')

    const unmapped = createRouter({ repos: [], projects: [] })
    expect(unmapped('/')).toBeUndefined()
    expect(unmapped('/a')).toBeUndefined()
  })

  it('keeps the first route on duplicate roots (repo route before worktree route)', () => {
    const repoAtSharedPath = makeRepo('repo-a', 'C:\\code\\app')
    const otherRepo = makeRepo('repo-b', 'C:\\code\\other')
    const router = createRouter({
      repos: [repoAtSharedPath, otherRepo],
      projects: [
        makeProject('p-a', [repoAtSharedPath.id], { kind: 'wsl', distro: 'Ubuntu' }),
        makeProject('p-b', [otherRepo.id], { kind: 'wsl', distro: 'Debian' })
      ],
      worktreeMeta: {
        [composeWorktreeId(otherRepo.id, 'C:\\code\\app')]: {}
      }
    })

    expect(router('C:\\code\\app')).toBe('Ubuntu')
    expect(router('C:\\code\\app\\nested')).toBe('Ubuntu')
  })

  it('does not match a sibling folder that only shares a name prefix', () => {
    const repo = makeRepo('app', 'C:\\src\\app')
    const router = createRouter({
      repos: [repo],
      projects: [makeProject('p-app', [repo.id], { kind: 'wsl', distro: 'Ubuntu' })]
    })

    expect(router('C:\\src\\app')).toBe('Ubuntu')
    expect(router('C:\\src\\app\\pkg')).toBe('Ubuntu')
    expect(router('C:\\src\\app-2')).toBeUndefined()
    expect(router('C:\\src\\app-2\\pkg')).toBeUndefined()
  })
})
