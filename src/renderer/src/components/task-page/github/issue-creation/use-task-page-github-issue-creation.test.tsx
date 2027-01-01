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

function makeGroups(query: string, selectedRepos: Repo[] = [REPO]) {
  const setTaskRefreshNonce = vi.fn()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test doubles only the members this hook reads; the pick type's other fields are never accessed.
  const groups = {
    githubLoad: { setTaskRefreshNonce },
    codeHostDetail: {
      setDialogWorkItem: vi.fn(),
      openGitHubDetailPage: vi.fn()
    },
    githubSearch: { appliedTaskSearch: query, githubViewerLogin: 'alice' },
    repoScope: { selectedRepos },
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
  // Contract mirrored from useTaskPageGitHubIssueCreation's reads (githubSourceCollections.awaitSave,
  // taskPageData.openGitHubWorkItem, githubTaskDrawerWorkItem); keep in sync when the hook reads more state.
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

function stubWindowApi(createResult: Record<string, unknown>): void {
  Object.defineProperty(globalThis.window, 'api', {
    configurable: true,
    value: {
      gh: {
        createIssue: async () => createResult,
        workItem: async () => null
      }
    }
  })
}

describe('useTaskPageGitHubIssueCreation created-row retention (#98799)', () => {
  it('registers the created issue for page-one retention when the filter matches', async () => {
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {})
    stubWindowApi({
      ok: true,
      number: 42,
      url: 'https://github.com/o/r/issues/42',
      bodySaveWarning: undefined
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
    // Why: the created row needs createdAt too, or the shared recency sort degrades the page.
    expect(entry?.item.createdAt).toBeTruthy()
    expect(debug).toHaveBeenCalledWith(
      expect.stringContaining('task-created-issue'),
      expect.objectContaining({ reason: 'created-insert', itemId: 'issue:42' })
    )
  })

  it('skips retention when the filter provably excludes the new issue', async () => {
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {})
    stubWindowApi({
      ok: true,
      number: 43,
      url: 'https://github.com/o/r/issues/43',
      bodySaveWarning: undefined
    })
    const { groups } = makeGroups('assignee:@me is:issue is:open label:blocker')
    setTaskPageGitHubMutationQueryKey('mk-1')
    const { result } = renderHook(() => useTaskPageGitHubIssueCreation(groups))
    await act(async () => {
      await result.current.handleCreateNewIssue()
    })
    expect(getTaskPageGitHubPendingCreatedIssue('repo-1', 'issue:43')).toBeUndefined()
    expect(debug).toHaveBeenCalledWith(
      expect.stringContaining('task-created-issue'),
      expect.objectContaining({ reason: 'created-skip-filter-mismatch', itemId: 'issue:43' })
    )
  })

  it('skips retention when the created repo is not in the selected set', async () => {
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {})
    stubWindowApi({
      ok: true,
      number: 44,
      url: 'https://github.com/o/r/issues/44',
      bodySaveWarning: undefined
    })
    const { groups } = makeGroups('is:issue is:open', [])
    setTaskPageGitHubMutationQueryKey('mk-1')
    const { result } = renderHook(() => useTaskPageGitHubIssueCreation(groups))
    await act(async () => {
      await result.current.handleCreateNewIssue()
    })
    expect(getTaskPageGitHubPendingCreatedIssue('repo-1', 'issue:44')).toBeUndefined()
    expect(debug).toHaveBeenCalledWith(
      expect.stringContaining('task-created-issue'),
      expect.objectContaining({ reason: 'created-skip-repo-unselected', itemId: 'issue:44' })
    )
  })

  it('skips a body-keyword insert when GitHub never stored the body', async () => {
    stubWindowApi({
      ok: true,
      number: 45,
      url: 'https://github.com/o/r/issues/45',
      // The title saved but the body did not, so body-derived matches are not provable.
      bodySaveWarning: 'body not saved'
    })
    const { groups } = makeGroups('nothing')
    setTaskPageGitHubMutationQueryKey('mk-1')
    const { result } = renderHook(() => useTaskPageGitHubIssueCreation(groups))
    await act(async () => {
      await result.current.handleCreateNewIssue()
    })
    expect(getTaskPageGitHubPendingCreatedIssue('repo-1', 'issue:45')).toBeUndefined()
  })
})
