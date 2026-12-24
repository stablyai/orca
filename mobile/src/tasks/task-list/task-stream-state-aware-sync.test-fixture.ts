import { GITHUB_EXACT_WORK_ITEM_TARGET_RUNTIME_CAPABILITY } from '../../../../src/shared/source-control/runtime/source-control-runtime-capabilities'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import type { GitHubRepoSources, RepoSummary } from '../mobile-tasks-provider-detail-types'

export const NOOP = () => {}
export const GITHUB_REPO: RepoSummary = {
  id: 'repo-1',
  displayName: 'app',
  path: '/work/app',
  kind: 'git'
}

export type GitHubTestRecord = {
  id: string
  type: 'issue' | 'pr'
  number: number
  title: string
  state: 'open' | 'closed' | 'merged'
  url: string
  labels: string[]
  updatedAt: string
  author: string
  assignedToMe: boolean
  reviewRequested?: boolean
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

export const makeGitHubRecord = (
  number: number,
  state: 'open' | 'closed' | 'merged',
  overrides: Partial<GitHubTestRecord> = {}
): GitHubTestRecord => {
  const type = overrides.type ?? 'issue'
  return {
    id: `${type}:${number}`,
    type,
    number,
    title: `Item #${number}`,
    state,
    url: `https://github.com/acme/app/${type === 'pr' ? 'pull' : 'issues'}/${number}`,
    labels: [],
    updatedAt: '2026-12-20T00:00:00Z',
    author: 'alice',
    assignedToMe: false,
    ...overrides
  }
}

export type StateAwareSyncHarnessOptions = {
  deferGitHubUpdate?: 'before-commit' | 'after-commit'
  deferGitHubMerge?: 'after-commit'
  deferGitLabUpdate?: 'after-commit'
  includeGitLab?: boolean
  extraRecords?: GitHubTestRecord[]
  repos?: RepoSummary[]
  initialSelectedRepoIds?: string[]
  recordsByRepoId?: Record<string, GitHubTestRecord[]>
  sourcesByRepoId?: Record<string, GitHubRepoSources>
  pageSize?: number
}

const GITLAB_ISSUE = {
  id: 'gl-1',
  type: 'issue',
  number: 11,
  title: 'GitLab cross-tab issue',
  url: 'https://gitlab.com/acme/app/-/issues/11',
  labels: [],
  updatedAt: '2026-12-20T00:00:00Z',
  author: 'alice'
} as const

const GITLAB_TODO = {
  id: 77,
  actionName: 'assigned',
  targetType: 'Issue',
  targetIid: 11,
  targetTitle: 'GitLab cross-tab issue',
  targetUrl: 'https://gitlab.com/acme/app/-/issues/11',
  projectPath: 'acme/app',
  updatedAt: '2026-12-20T00:00:00Z'
} as const

const DEFAULT_RECORDS: GitHubTestRecord[] = [
  makeGitHubRecord(42, 'open', { title: 'Fix mobile sync', labels: ['bug'], assignedToMe: true }),
  makeGitHubRecord(99, 'closed', {
    title: 'Previously closed issue',
    labels: ['bug'],
    updatedAt: '2026-12-19T00:00:00Z',
    assignedToMe: true
  }),
  makeGitHubRecord(7, 'open', {
    type: 'pr',
    title: 'Ship task sync',
    updatedAt: '2026-12-20T01:00:00Z',
    reviewRequested: true
  })
]

const makeDeferral = () => {
  let resolve: (() => void) | null = null
  return {
    wait: () =>
      new Promise<void>((next) => {
        resolve = next
      }),
    take: () => {
      const fn = resolve
      resolve = null
      return fn
    }
  }
}

const waitQueue = (hold: boolean, queue: (() => void)[]) =>
  hold
    ? new Promise<void>((resolve) => {
        queue.push(resolve)
      })
    : Promise.resolve()

const waitIf = (cond: boolean, fn: () => Promise<void>) => (cond ? fn() : Promise.resolve())

const cloneRecords = (list: readonly GitHubTestRecord[]) => list.map((record) => ({ ...record }))

const rpcStub = (sendRequest: RpcClient['sendRequest']): RpcClient => ({
  sendRequest,
  subscribe: () => NOOP,
  updateTerminalSubscriptionViewport: NOOP,
  getState: () => 'connected',
  getGeneration: () => 1,
  getReconnectAttempt: () => 0,
  getLastConnectedAt: () => 0,
  onStateChange: () => NOOP,
  notifyForeground: NOOP,
  close: NOOP
})

export function createStateAwareSyncRpc(options?: StateAwareSyncHarnessOptions) {
  const sent: { method: string; params: Record<string, unknown> | undefined }[] = []
  let holdGitHubBatch = false
  const pendingGitHubBatch: (() => void)[] = []
  let holdGitHubList = false
  const pendingGitHubList: (() => void)[] = []
  const repos = options?.repos ?? [GITHUB_REPO]
  const recordsByRepoId: Record<string, GitHubTestRecord[]> = options?.recordsByRepoId
    ? Object.fromEntries(
        Object.entries(options.recordsByRepoId).map(([repoId, list]) => [
          repoId,
          cloneRecords(list)
        ])
      )
    : { [GITHUB_REPO.id]: cloneRecords([...DEFAULT_RECORDS, ...(options?.extraRecords ?? [])]) }
  let gitlabIssueState: 'opened' | 'closed' = 'opened'
  const githubUpdate = makeDeferral()
  const githubMerge = makeDeferral()
  const gitlabUpdate = makeDeferral()

  const parseRepoId = (raw: unknown): string =>
    typeof raw === 'string' && raw.startsWith('id:')
      ? raw.slice(3)
      : (repos[0]?.id ?? GITHUB_REPO.id)

  const queryGitHub = (query: string, repoId: string, page?: number) => {
    const matched = (recordsByRepoId[repoId] ?? []).filter(
      (r) =>
        (!query.includes('is:issue') || r.type === 'issue') &&
        (!query.includes('is:pr') || r.type === 'pr') &&
        (!query.includes('is:open') || r.state === 'open') &&
        (!query.includes('is:closed') || r.state === 'closed') &&
        (!query.includes('is:merged') || r.state === 'merged') &&
        (!query.includes('label:bug') || r.labels.includes('bug')) &&
        (!query.includes('assignee:@me') || r.assignedToMe) &&
        (!query.includes('review-requested:@me') || Boolean(r.reviewRequested)) &&
        (!query.includes('author:@me') || r.type === 'pr')
    )
    if (!options?.pageSize || !page || page < 1) {
      return matched
    }
    const start = (page - 1) * options.pageSize
    return matched.slice(start, start + options.pageSize)
  }

  const applyGitHubIssueUpdate = (record: Record<string, unknown> | undefined) => {
    const number = typeof record?.number === 'number' ? record.number : -1
    const updates = isRecord(record?.updates) ? record.updates : {}
    const repoRef =
      isRecord(record?.issueTarget) && isRecord(record.issueTarget.repository)
        ? record.issueTarget.repository
        : undefined
    const targetSlug =
      typeof repoRef?.owner === 'string' && typeof repoRef?.repo === 'string'
        ? `${repoRef.owner.toLowerCase()}/${repoRef.repo.toLowerCase()}`
        : null
    for (const target of Object.values(recordsByRepoId).flat()) {
      if (
        target.type !== 'issue' ||
        target.number !== number ||
        (targetSlug && !target.url.toLowerCase().includes(`/${targetSlug}/issues/${number}`))
      ) {
        continue
      }
      if (updates.state === 'closed' || updates.state === 'open') {
        target.state = updates.state
      }
      if (typeof updates.title === 'string') {
        target.title = updates.title
      }
    }
  }

  const client = rpcStub(async (method, params): Promise<RpcResponse> => {
    const record = isRecord(params) ? params : undefined
    sent.push({ method, params: record })
    const id = String(sent.length)
    if (method === 'status.get') {
      return {
        id,
        ok: true,
        result: {
          runtimeId: 'runtime-1',
          hostDescriptor: { installationId: 'install-1' },
          capabilities: [GITHUB_EXACT_WORK_ITEM_TARGET_RUNTIME_CAPABILITY]
        }
      }
    }
    if (method === 'github.listWorkItemsBatch') {
      await waitQueue(holdGitHubBatch, pendingGitHubBatch)
      const repoId = parseRepoId(record?.repo)
      const queries = Array.isArray(record?.queries)
        ? record.queries.filter((q): q is string => typeof q === 'string')
        : []
      return {
        id,
        ok: true,
        result: { results: queries.map((query) => ({ items: queryGitHub(query, repoId) })) }
      }
    }
    if (method === 'github.listWorkItems') {
      await waitQueue(holdGitHubList, pendingGitHubList)
      const repoId = parseRepoId(record?.repo)
      const query = typeof record?.query === 'string' ? record.query : ''
      const page = typeof record?.page === 'number' ? record.page : undefined
      const sources = options?.sourcesByRepoId?.[repoId]
      return {
        id,
        ok: true,
        result: { items: queryGitHub(query, repoId, page), ...(sources ? { sources } : {}) }
      }
    }
    if (method === 'github.countWorkItems') {
      return { id, ok: true, result: 1 }
    }
    if (method === 'github.updateIssue') {
      if (options?.deferGitHubUpdate === 'after-commit') {
        applyGitHubIssueUpdate(record)
        await githubUpdate.wait()
      } else if (options?.deferGitHubUpdate === 'before-commit') {
        await githubUpdate.wait()
        applyGitHubIssueUpdate(record)
      } else {
        applyGitHubIssueUpdate(record)
      }
      return { id, ok: true, result: { ok: true } }
    }
    if (method === 'github.mergePR') {
      const prNumber = typeof record?.prNumber === 'number' ? record.prNumber : -1
      const target = Object.values(recordsByRepoId)
        .flat()
        .find((item) => item.type === 'pr' && item.number === prNumber)
      if (target) {
        target.state = 'merged'
      }
      await waitIf(options?.deferGitHubMerge === 'after-commit', githubMerge.wait)
      return { id, ok: true, result: { ok: true } }
    }
    if (method === 'gitlab.listWorkItems') {
      const items =
        record?.state === gitlabIssueState ? [{ ...GITLAB_ISSUE, state: gitlabIssueState }] : []
      return { id, ok: true, result: { items } }
    }
    if (method === 'gitlab.todos') {
      return { id, ok: true, result: gitlabIssueState === 'opened' ? [GITLAB_TODO] : [] }
    }
    if (method === 'gitlab.updateIssue') {
      const updates = isRecord(record?.updates) ? record.updates : {}
      if (updates.state === 'closed' || updates.state === 'opened') {
        gitlabIssueState = updates.state
      }
      await waitIf(options?.deferGitLabUpdate === 'after-commit', gitlabUpdate.wait)
      return { id, ok: true, result: { ok: true } }
    }
    return { id, ok: true, result: null }
  })

  return {
    client,
    repos,
    sent,
    pendingGitHubBatch,
    pendingGitHubList,
    setHoldGitHubBatch: (hold: boolean) => {
      holdGitHubBatch = hold
    },
    setHoldGitHubList: (hold: boolean) => {
      holdGitHubList = hold
    },
    takeGitHubUpdate: githubUpdate.take,
    takeGitHubMerge: githubMerge.take,
    takeGitLabUpdate: gitlabUpdate.take
  }
}
