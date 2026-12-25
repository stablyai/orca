import type { TaskProvider } from '../../../../src/shared/work-items/task-providers'
import { GITHUB_EXACT_WORK_ITEM_TARGET_RUNTIME_CAPABILITY } from '../../../../src/shared/source-control/runtime/source-control-runtime-capabilities'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import type { GitHubRepoSources, RepoSummary } from '../mobile-tasks-provider-detail-types'
import type { TaskItem } from '../mobile-tasks-project-workspace-types'
import type { GitHubProjectRow } from '../mobile-tasks-view-state-types'
import type { TasksView } from './task-view'

export type RecordedCall = {
  method: string
  params: Record<string, unknown> | undefined
}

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

export type ProjectEditSyncHarnessOptions = {
  initialView?: TasksView
  visibleProviders?: TaskProvider[]
  deferProjectUpdate?: boolean
  deferLinearCreate?: boolean
  repos?: RepoSummary[]
  githubRecords?: GitHubTestRecord[]
  sourcesByRepoId?: Record<string, GitHubRepoSources>
  findProjectRowRepo?: (row: GitHubProjectRow, githubHost?: string) => RepoSummary | null
  mergeResponse?: { ok: true; queued?: boolean }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

export function createProjectEditSyncRpc(options?: ProjectEditSyncHarnessOptions) {
  const sent: RecordedCall[] = []
  const repos = options?.repos ?? [GITHUB_REPO]
  let connectionGeneration = 1
  let holdGitHubBatch = false
  const pendingGitHubBatch: (() => void)[] = []
  let holdLinearList = false
  const pendingLinearList: (() => void)[] = []
  let pendingProjectUpdate: (() => void) | null = null
  let pendingLinearCreate: (() => void) | null = null

  const githubRecords: GitHubTestRecord[] = options?.githubRecords
    ? options.githubRecords.map((record) => ({ ...record }))
    : [
        {
          id: 'issue:42',
          type: 'issue',
          number: 42,
          title: 'Board issue #42',
          state: 'open',
          url: 'https://github.com/acme/app/issues/42',
          labels: [],
          updatedAt: '2026-12-20T00:00:00Z',
          author: 'alice',
          assignedToMe: true
        },
        {
          id: 'pr:7',
          type: 'pr',
          number: 7,
          title: 'Board PR #7',
          state: 'open',
          url: 'https://github.com/acme/app/pull/7',
          labels: [],
          updatedAt: '2026-12-20T01:00:00Z',
          author: 'alice',
          assignedToMe: false,
          reviewRequested: true
        }
      ]

  const linearIssues = [
    {
      id: 'ws-a:ENG-1',
      identifier: 'ENG-1',
      title: 'Linear task',
      url: 'https://linear.app/ws-a/issue/ENG-1',
      updatedAt: '2026-12-20T00:00:00Z',
      priority: 2,
      labels: [],
      state: { name: 'In Progress', type: 'started', color: '#f2c94c' },
      team: { id: 'team-a', name: 'team-a', key: 'ENG' },
      workspaceId: 'ws-a',
      workspaceName: 'ws-a'
    }
  ]

  const queryGitHub = (query: string) =>
    githubRecords.filter(
      (r) =>
        (!query.includes('is:issue') || r.type === 'issue') &&
        (!query.includes('is:pr') || r.type === 'pr') &&
        (!query.includes('is:open') || r.state === 'open') &&
        (!query.includes('is:closed') || r.state === 'closed') &&
        (!query.includes('assignee:@me') || r.assignedToMe) &&
        (!query.includes('review-requested:@me') || Boolean(r.reviewRequested)) &&
        (!query.includes('author:@me') || r.type === 'pr')
    )

  const client: RpcClient = {
    sendRequest: async (method, params): Promise<RpcResponse> => {
      const record = isRecord(params) ? params : undefined
      sent.push({ method, params: record })
      const ok = (result: unknown): RpcResponse => ({ id: String(sent.length), ok: true, result })
      if (method === 'status.get') {
        return ok({
          runtimeId: 'runtime-1',
          hostDescriptor: { installationId: 'install-1' },
          capabilities: [GITHUB_EXACT_WORK_ITEM_TARGET_RUNTIME_CAPABILITY]
        })
      }
      if (method === 'github.listWorkItemsBatch') {
        if (holdGitHubBatch) {
          await new Promise<void>((resolve) => {
            pendingGitHubBatch.push(resolve)
          })
        }
        const queries = Array.isArray(record?.queries)
          ? record.queries.filter((q): q is string => typeof q === 'string')
          : []
        return ok({ results: queries.map((query) => ({ items: queryGitHub(query) })) })
      }
      if (method === 'github.listWorkItems') {
        const repoId =
          typeof record?.repo === 'string' && record.repo.startsWith('id:')
            ? record.repo.slice(3)
            : (repos[0]?.id ?? GITHUB_REPO.id)
        const sources = options?.sourcesByRepoId?.[repoId]
        return ok({
          items: queryGitHub(typeof record?.query === 'string' ? record.query : ''),
          ...(sources ? { sources } : {})
        })
      }
      if (method === 'github.countWorkItems') {
        return ok(1)
      }
      if (method === 'github.project.updateIssueBySlug') {
        if (options?.deferProjectUpdate) {
          await new Promise<void>((resolve) => {
            pendingProjectUpdate = resolve
          })
        }
        const number = typeof record?.number === 'number' ? record.number : -1
        const owner = typeof record?.owner === 'string' ? record.owner.toLowerCase() : null
        const repoName = typeof record?.repo === 'string' ? record.repo.toLowerCase() : null
        const slug = owner && repoName ? `${owner}/${repoName}` : null
        const updates = isRecord(record?.updates) ? record.updates : {}
        const target = githubRecords.find(
          (item) =>
            item.type === 'issue' &&
            item.number === number &&
            (!slug || item.url.toLowerCase().includes(`/${slug}/issues/${number}`))
        )
        if (target) {
          if (updates.state === 'closed' || updates.state === 'open') {
            target.state = updates.state
          }
          if (typeof updates.title === 'string') {
            target.title = updates.title
          }
          if (Array.isArray(updates.removeAssignees) && updates.removeAssignees.includes('alice')) {
            target.assignedToMe = false
          }
        }
        return ok({ ok: true })
      }
      if (method === 'github.mergePR') {
        const prNumber = typeof record?.prNumber === 'number' ? record.prNumber : -1
        const mergeResponse = options?.mergeResponse ?? { ok: true }
        if (!mergeResponse.queued) {
          const target = githubRecords.find(
            (item) => item.type === 'pr' && item.number === prNumber
          )
          if (target) {
            target.state = 'merged'
          }
        }
        return ok(mergeResponse)
      }
      if (method === 'linear.listIssues') {
        if (holdLinearList) {
          await new Promise<void>((resolve) => {
            pendingLinearList.push(resolve)
          })
        }
        return ok({ items: linearIssues })
      }
      if (method === 'linear.createIssue') {
        if (options?.deferLinearCreate) {
          await new Promise<void>((resolve) => {
            pendingLinearCreate = resolve
          })
        }
        const title = typeof record?.title === 'string' ? record.title : 'Sub-issue'
        const num = linearIssues.length + 1
        const identifier = `ENG-${num}`
        const id = `ws-a:${identifier}`
        linearIssues.push({
          ...linearIssues[0],
          id,
          identifier,
          title,
          url: `https://linear.app/ws-a/issue/${identifier}`
        })
        return ok({ ok: true, id, identifier, title })
      }
      return ok(null)
    },
    subscribe: () => NOOP,
    updateTerminalSubscriptionViewport: NOOP,
    getState: () => 'connected',
    getGeneration: () => connectionGeneration,
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => 0,
    onStateChange: () => NOOP,
    notifyForeground: NOOP,
    close: NOOP
  }

  const linearTask: Extract<TaskItem, { provider: 'linear' }> = {
    key: 'linear:ws-a:ENG-1',
    provider: 'linear',
    title: 'Linear task',
    subtitle: 'ENG-1',
    status: 'In Progress',
    updatedAt: '2026-12-20T00:00:00Z',
    source: linearIssues[0]
  }

  return {
    client,
    repos,
    sent,
    linearTask,
    pendingGitHubBatch,
    pendingLinearList,
    setHoldGitHubBatch: (hold: boolean) => {
      holdGitHubBatch = hold
    },
    setHoldLinearList: (hold: boolean) => {
      holdLinearList = hold
    },
    takeProjectUpdate: () => {
      const next = pendingProjectUpdate
      pendingProjectUpdate = null
      return next
    },
    takeLinearCreate: () => {
      const next = pendingLinearCreate
      pendingLinearCreate = null
      return next
    },
    bumpConnectionGeneration: () => {
      connectionGeneration += 1
    },
    addOpenGitHubIssue: (number: number, title: string) => {
      githubRecords.push({
        id: `issue:${number}`,
        type: 'issue',
        number,
        title,
        state: 'open',
        url: `https://github.com/acme/app/issues/${number}`,
        labels: [],
        updatedAt: '2026-12-20T02:00:00Z',
        author: 'alice',
        assignedToMe: true
      })
    }
  }
}
