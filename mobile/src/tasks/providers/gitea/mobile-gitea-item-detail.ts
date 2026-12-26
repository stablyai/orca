import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../../transport/rpc/rpc-operation-result-reader'
import type { TaskItem } from '../../mobile-tasks-project-workspace-types'
import type {
  DetailComment,
  DetailPayload,
  GitHubDetailCheck,
  GiteaTaskWorkItem
} from '../../mobile-tasks-provider-detail-types'
import {
  giteaCheckListSchema,
  giteaCommentListSchema,
  giteaIssueDetailSchema,
  giteaPullRequestDetailSchema
} from './gitea-detail-reply-schema'
import { englishStatusFallback } from '../../item-detail/mobile-tasks-item-mapping'
import { giteaStatusLabel } from './mobile-gitea-status-label'

type GiteaTask = Extract<TaskItem, { provider: 'gitea' }>

const READ_TIMEOUT = { timeoutMs: 30_000 }

const giteaIssueRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'gitea.issue-detail',
    method: 'gitea.issue',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('gitea-issue', giteaIssueDetailSchema)
  })
)

const giteaPullRequestRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'gitea.pr-detail',
    method: 'gitea.prDetail',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('gitea-pr', giteaPullRequestDetailSchema)
  })
)

const giteaCommentsRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'gitea.issue-comments',
    method: 'gitea.issueComments',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('gitea-comments', giteaCommentListSchema)
  })
)

// Checks are advisory: a refused read leaves the PR readable without them.
const giteaChecksRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'gitea.pr-checks-or-skip',
    method: 'gitea.prChecks',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('gitea-checks', giteaCheckListSchema)
  })
)

/** Gitea commit statuses in the GitHub check shape the shared classifier and checks list read. */
function toDetailCheck(check: {
  context: string
  state: 'success' | 'failure' | 'pending' | 'error' | 'warning'
  targetUrl?: string
}): GitHubDetailCheck {
  const conclusion =
    check.state === 'success'
      ? 'success'
      : check.state === 'warning'
        ? 'neutral'
        : check.state === 'pending'
          ? null
          : 'failure'
  return {
    name: check.context,
    status: conclusion === null ? 'in_progress' : 'completed',
    conclusion,
    url: check.targetUrl ?? null
  }
}

export type GiteaItemDetail = {
  payload: Extract<DetailPayload, { provider: 'gitea' }>
  // The item as the host now reports it, for the heading and the list row.
  fresh: Pick<GiteaTaskWorkItem, 'title' | 'state' | 'draft'>
}

type ItemFacts = {
  fresh: GiteaItemDetail['fresh']
  body: string
  labels: string[]
  assignees: string[]
  headSha?: string
}

async function readItemFacts(
  client: RpcClient,
  item: GiteaTask,
  params: { repo: string; number: number }
): Promise<ItemFacts> {
  if (item.source.type === 'pr') {
    const pr = giteaPullRequestRead.interpret(
      await giteaPullRequestRead.request(client, params, READ_TIMEOUT)
    )
    if (!pr) {
      throw new Error('Details not found')
    }
    return {
      fresh: {
        title: pr.title,
        state: pr.state === 'draft' ? 'open' : pr.state,
        draft: pr.state === 'draft'
      },
      body: pr.body ?? '',
      labels: [],
      assignees: [],
      headSha: pr.headSha
    }
  }
  const issue = giteaIssueRead.interpret(await giteaIssueRead.request(client, params, READ_TIMEOUT))
  if (!issue) {
    throw new Error('Details not found')
  }
  return {
    fresh: { title: issue.title, state: issue.state, draft: false },
    body: issue.body ?? '',
    labels: issue.labels ?? [],
    assignees: (issue.assignees ?? []).map((user) => user.login)
  }
}

async function readChecks(
  client: RpcClient,
  repo: string,
  headSha: string | undefined
): Promise<GitHubDetailCheck[]> {
  if (!headSha) {
    return []
  }
  const accepted = giteaChecksRead.interpret(
    await giteaChecksRead.request(client, { repo, headSha }, READ_TIMEOUT)
  )
  return accepted.accepted ? (accepted.value ?? []).map(toDetailCheck) : []
}

/** One Gitea issue or PR with its discussion; PRs add their commit statuses. */
export async function readGiteaItemDetail(
  client: RpcClient,
  item: GiteaTask
): Promise<GiteaItemDetail> {
  const params = { repo: `id:${item.source.repoId}`, number: item.source.number }
  const [facts, commentsReply] = await Promise.all([
    readItemFacts(client, item, params),
    giteaCommentsRead.request(client, params, READ_TIMEOUT)
  ])
  const checks = await readChecks(client, params.repo, facts.headSha)
  const comments: DetailComment[] = giteaCommentsRead.interpret(commentsReply).map((comment) => ({
    id: comment.id,
    author: comment.user?.login,
    authorAvatarUrl: comment.user?.avatarUrl,
    body: comment.body,
    createdAt: comment.createdAt
  }))
  const { fresh, body, labels, assignees } = facts
  return {
    payload: { provider: 'gitea', targetKey: item.key, body, comments, labels, assignees, checks },
    fresh
  }
}

/** The row with the host's current title and state, or the same object when nothing changed. */
export function withFreshGiteaState(task: GiteaTask, fresh: GiteaItemDetail['fresh']): GiteaTask {
  const { source } = task
  if (
    source.title === fresh.title &&
    source.state === fresh.state &&
    source.draft === fresh.draft
  ) {
    return task
  }
  const next = { ...source, ...fresh }
  return {
    ...task,
    title: fresh.title,
    status: giteaStatusLabel(next, englishStatusFallback),
    source: next
  }
}
