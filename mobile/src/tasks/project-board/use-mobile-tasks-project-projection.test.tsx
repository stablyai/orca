import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RepoSummary } from '../mobile-tasks-provider-detail-types'
import { useMobileTasksProjectProjection } from './use-mobile-tasks-project-projection'

vi.mock('react-native', () => ({}))

type ProjectionModel = Parameters<typeof useMobileTasksProjectProjection>[0]

let root: ReactTestRenderer | null = null

afterEach(() => {
  act(() => root?.unmount())
  root = null
})

function projectWorkspaceRepos(repos: RepoSummary[]): RepoSummary[] {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests supply the slice of WorkspaceAndProjectStateModel read by useMobileTasksProjectProjection.
  const model = {
    actionItem: null,
    client: null,
    collapsedGitHubProjectGroups: new Set<string>(),
    connState: 'connected',
    githubProjectHiddenFieldIdsByView: {},
    githubProjectSettings: { activeProject: null },
    githubProjectSortOverride: null,
    githubProjectTable: null,
    githubRepoSlugCache: {},
    linearStatusPickerItem: null,
    projectRowDetail: null,
    repoList: { state: { status: 'loaded' } },
    repos,
    effectiveRepoIds: new Set<string>(),
    taskSource: 'linear',
    taskStateHydrated: true,
    tasksSupportState: { kind: 'unknown' }
  } as unknown as ProjectionModel
  let workspaceRepos: RepoSummary[] = []
  function Harness() {
    workspaceRepos = useMobileTasksProjectProjection(model).workspaceRepos
    return null
  }
  act(() => {
    root = create(<Harness />)
  })
  return workspaceRepos
}

describe('useMobileTasksProjectProjection workspaceRepos', () => {
  it('offers folder projects as task workspace targets and keeps hidden projects out', () => {
    const gitRepo: RepoSummary = {
      id: 'repo-git',
      displayName: 'orca',
      path: '/r/orca',
      kind: 'git'
    }
    const folderProject: RepoSummary = {
      id: 'project-folder',
      displayName: 'Multi-Repo Project',
      path: '/r/multi',
      kind: 'folder'
    }
    const hiddenRepo: RepoSummary = {
      id: 'repo-hidden',
      displayName: 'hidden',
      path: '/r/hidden',
      kind: 'git',
      hiddenAt: 1
    }

    expect(
      projectWorkspaceRepos([gitRepo, folderProject, hiddenRepo]).map((repo) => repo.id)
    ).toEqual(['repo-git', 'project-folder'])
  })
})
