// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { useTaskPageGitHubIssueCreation } from './use-task-page-github-issue-creation'
import {
  getTaskPageGitHubPendingCreatedIssue,
  setTaskPageGitHubMutationQueryKey
} from '@/store/github/task-records/task-page-github-work-item-mutation-registry'
import type { Repo } from '#shared/repository/repo-types'
import type { GitHubAssignableUser } from '#shared/github/pull-requests/pull-request-types'

const REPO: Repo = {
  id: 'repo-1',
  path: '/fixture/repo',
  displayName: 'orca',
  badgeColor: '#000000',
  addedAt: 1
}

const ASSIGNEE: GitHubAssignableUser = {
  login: 'alice',
  name: null,
  avatarUrl: ''
}

function makeGroups(query: string) {
  const setTaskRefreshNonce = vi.fn()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test doubles only the members this hook reads; the pick type's other fields are never accessed.
  const groups = {
    githubLoad: { setTaskRefreshNonce },
    codeHostDetail: {
      setDialogWorkItem: vi.fn(),
      openGitHubDetailPage: vi.fn()
    },
    githubSearch: { appliedTaskSearch: query, githubViewerLogin: 'alice' },
    repoScope: { selectedRepos: [REPO] },
    githubMutations: { githubWorkItemMutationQueryKey: 'mk-1' },
    newGitHubIssue: {
      setNewIssueOpen: vi.fn(),
      newIssueTitle: 'Login button broken',
      setNewIssueTitle: vi.fn(),
      newIssueBody: 'The button does nothing',
      setNewIssueBody: vi.fn(),
      newIssueLabels: ['bug'],
      setNewIssueLabels: vi.fn(),
      newIssueAssignees: [ASSIGNEE],
      setNewIssueAssignees: vi.fn(),
      newIssueSubmitting: false,
      setNewIssueSubmitting: vi.fn(),
      setNewIssueDraft: vi.fn(),
      clearNewIssueDraft: vi.fn(),
      newIssueTargetRepo: REPO,
      newIssueSourceContext: null,
      newIssueRuntimeTarget: null
    }
  } as unknown as Parameters<typeof useTaskPageGitHubIssueCreation>[0]
  return { groups, setTaskRefreshNonce }
}

vi.mock('@/store/index', () => ({
  useAppStore: {
    getState: () => ({
      githubSourceCollections: {
        // Resolved truthy function: the source is safe to write to.
        awaitSave: async () => () => true
      },
      taskPageData: {},
      githubTaskDrawerWorkItem: null
    })
  }
}))

afterEach(() => {
  vi.restoreAllMocks()
  // Moving the mutation query key is the registry's documented clear point.
  setTaskPageGitHubMutationQueryKey(`reset-${String(Math.random())}`)
})

describe('useTaskPageGitHubIssueCreation created-row retention (#98799)', () => {
  it('registers the created issue for page-one retention when the filter matches', async () => {
    vi.stubGlobal('window', globalThis.window)
    Object.defineProperty(globalThis.window, 'api', {
      configurable: true,
      value: {
        gh: {
          createIssue: async () => ({
            ok: true,
            number: 42,
            url: 'https://github.com/o/r/issues/42',
            bodySaveWarning: undefined
          }),
          workItem: async () => null
        }
      }
    })
    const { groups, setTaskRefreshNonce } = makeGroups('is:issue is:open')
    setTaskPageGitHubMutationQueryKey('mk-1')
    const { result } = renderHook(() => useTaskPageGitHubIssueCreation(groups))
    await act(async () => {
      await result.current.handleCreateNewIssue()
    })
    expect(setTaskRefreshNonce).toHaveBeenCalled()
    const entry = getTaskPageGitHubPendingCreatedIssue('repo-1', 'issue:42')
    expect(entry?.item.title).toBe('Login button broken')
    expect(entry?.queryKey).toBe('mk-1')
  })

  it('skips retention when the filter provably excludes the new issue', async () => {
    Object.defineProperty(globalThis.window, 'api', {
      configurable: true,
      value: {
        gh: {
          createIssue: async () => ({
            ok: true,
            number: 43,
            url: 'https://github.com/o/r/issues/43',
            bodySaveWarning: undefined
          }),
          workItem: async () => null
        }
      }
    })
    const { groups } = makeGroups('assignee:@me is:issue is:open label:blocker')
    setTaskPageGitHubMutationQueryKey('mk-1')
    const { result } = renderHook(() => useTaskPageGitHubIssueCreation(groups))
    await act(async () => {
      await result.current.handleCreateNewIssue()
    })
    expect(getTaskPageGitHubPendingCreatedIssue('repo-1', 'issue:43')).toBeUndefined()
  })
})
