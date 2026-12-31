import type { RpcRequest, RpcResponse } from './mock-server-rpc-handlers'

type Respond = (response: RpcResponse) => void
type Success = (id: string, result: unknown, streaming?: boolean) => RpcResponse

const MOCK_GITHUB_WORK_ITEMS = [
  {
    repoId: 'repo-1',
    id: 'gh-issue-401',
    type: 'issue',
    number: 401,
    title: 'Fix mobile bundle boot',
    state: 'OPEN',
    url: 'https://github.com/example-org/orca/issues/401',
    updatedAt: '2026-12-09T12:00:00.000Z',
    labels: ['mobile', 'bug'],
    author: 'octocat'
  },
  {
    repoId: 'repo-2',
    id: 'gh-issue-402',
    type: 'issue',
    number: 402,
    title: 'Add offline retry notice',
    state: 'OPEN',
    url: 'https://github.com/example-org/dashboard/issues/402',
    updatedAt: '2026-12-09T11:00:00.000Z',
    labels: ['mobile'],
    author: 'hubot'
  }
]

function filterMockWorkItems(params: Record<string, unknown> | undefined) {
  const repoParam = typeof params?.repo === 'string' ? params.repo.replace(/^id:/, '') : ''
  const rawQuery = typeof params?.query === 'string' ? params.query.trim().toLowerCase() : ''
  const tokens = rawQuery.split(/\s+/).filter(Boolean)
  const wantIssue = tokens.includes('is:issue')
  const wantPr = tokens.includes('is:pr')
  const textTerms = tokens.filter((token) => !/^[a-z-]+:/.test(token))
  return MOCK_GITHUB_WORK_ITEMS.filter((item) => {
    if (repoParam && item.repoId !== repoParam) {
      return false
    }
    if (wantIssue && item.type !== 'issue') {
      return false
    }
    if (wantPr && item.type !== 'pr') {
      return false
    }
    return textTerms.every(
      (term) => item.title.toLowerCase().includes(term) || String(item.number).includes(term)
    )
  }).map(({ repoId: _repoId, ...item }) => item)
}

export function handleMockTasksRequest(
  request: RpcRequest,
  respond: Respond,
  success: Success
): boolean {
  switch (request.method) {
    case 'preflight.check':
      respond(
        success(request.id, {
          gh: { installed: true, authenticated: true },
          glab: { installed: false, authenticated: false }
        })
      )
      return true

    case 'linear.status':
      respond(
        success(request.id, {
          connected: false,
          workspaces: [],
          selectedWorkspaceId: null,
          activeWorkspaceId: null
        })
      )
      return true

    case 'jira.status':
      respond(success(request.id, { connected: false, sites: [] }))
      return true

    case 'github.repoSlug':
    case 'github.repoIssueSource':
      respond(success(request.id, { owner: 'example-org', repo: 'orca' }))
      return true

    case 'github.listWorkItems': {
      const items = filterMockWorkItems(request.params)
      respond(success(request.id, { items, sources: { issues: null, prs: null }, errors: [] }))
      return true
    }

    case 'github.listWorkItemsBatch': {
      const queries = Array.isArray(request.params?.queries)
        ? request.params.queries.filter((q): q is string => typeof q === 'string')
        : []
      const results = queries.map((query) => ({
        items: filterMockWorkItems({ ...request.params, query })
      }))
      respond(success(request.id, { results, sources: { issues: null, prs: null } }))
      return true
    }

    case 'github.countWorkItems':
      respond(success(request.id, filterMockWorkItems(request.params).length))
      return true

    case 'settings.update':
      respond(success(request.id, { ok: true }))
      return true

    default:
      return false
  }
}
