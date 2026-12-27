import type {
  HostedReviewApproval,
  HostedReviewInfo
} from '#shared/source-control/hosted-review/hosted-review-contracts'
import {
  getHostedReviewLocalGitOptions,
  type HostedReviewExecutionOptions
} from '../../source-control/hosted-review-git-options'
import { acquire, release } from '../requests/glab-request-admission'
import { glabHostnameArgs, glabProjectExecOptions } from '../projects/gitlab-project-ref-resolution'
import { glabExecFileAsync } from '../../git/command-runner/hosted-cli/glab-exec-file'
import type { ProjectRef } from '../projects/project-ref-parser'

/** One GraphQL read per project refreshes approval for every open MR shown, at most this often. */
const MR_APPROVAL_REFRESH_INTERVAL_MS = 30_000
// shortcut: tracks the 100 most recently shown MRs per project (one GraphQL page); page if more are shown.
const MAX_TRACKED_IIDS = 100

type ProjectApprovals = {
  repoPath: string
  projectRef: ProjectRef
  connectionId: string | null
  options: HostedReviewExecutionOptions
  iids: Set<number>
  approvals: Map<number, HostedReviewApproval>
  fetchedAt: number
  refreshing: Promise<void> | null
}

const projects = new Map<string, ProjectApprovals>()

// Keyed by project too, so a checkout whose origin changed never shows the old project's approvals.
function projectKey(repoPath: string, connectionId: string | null, projectRef: ProjectRef): string {
  return [connectionId ?? '', repoPath, projectRef.host, projectRef.path].join('\0')
}

type RawApprovalNode = {
  iid?: unknown
  approvalsRequired?: unknown
  approvalsLeft?: unknown
  approvedBy?: { nodes?: ({ id?: unknown } | null)[] } | null
  userPermissions?: { canApprove?: unknown } | null
} | null

function nonNegativeInt(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0
}

function parseApprovals(stdout: string): Map<number, HostedReviewApproval> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every field read below is type-checked before use.
  const { data } = JSON.parse(stdout) as {
    data?: {
      currentUser?: { id?: unknown } | null
      project?: { mergeRequests?: { nodes?: RawApprovalNode[] } | null } | null
    }
  }
  const approvals = new Map<number, HostedReviewApproval>()
  const userId = data?.currentUser?.id
  if (typeof userId !== 'string') {
    return approvals
  }
  for (const node of data?.project?.mergeRequests?.nodes ?? []) {
    const iid = Number(node?.iid)
    const canApprove = node?.userPermissions?.canApprove
    // Why: a missing permission means unknown, never permission to approve.
    if (!node || !Number.isSafeInteger(iid) || typeof canApprove !== 'boolean') {
      continue
    }
    const approvers = node.approvedBy?.nodes ?? []
    approvals.set(iid, {
      approvalsRequired: nonNegativeInt(node.approvalsRequired),
      approvalsLeft: nonNegativeInt(node.approvalsLeft),
      approvedCount: approvers.length,
      userCanApprove: canApprove,
      userHasApproved: approvers.some((approver) => approver?.id === userId)
    })
  }
  return approvals
}

async function fetchApprovals(entry: ProjectApprovals): Promise<Map<number, HostedReviewApproval>> {
  const { repoPath, projectRef, connectionId } = entry
  const localGitOptions = getHostedReviewLocalGitOptions(entry.options)
  const iids = JSON.stringify([...entry.iids].map(String))
  const query = `query { currentUser { id } project(fullPath: ${JSON.stringify(projectRef.path)}) { mergeRequests(iids: ${iids}, first: ${MAX_TRACKED_IIDS}) { nodes { iid approvalsRequired approvalsLeft approvedBy { nodes { id } } userPermissions { canApprove } } } } }`
  await acquire()
  try {
    const { stdout } = await glabExecFileAsync(
      [
        'api',
        ...glabHostnameArgs(projectRef, repoPath, connectionId, localGitOptions),
        'graphql',
        '-f',
        `query=${query}`
      ],
      glabProjectExecOptions(repoPath, projectRef, connectionId, localGitOptions)
    )
    return parseApprovals(stdout)
  } finally {
    release()
  }
}

function refresh(entry: ProjectApprovals): Promise<void> {
  entry.refreshing ??= (async () => {
    let approvals = new Map<number, HostedReviewApproval>()
    try {
      approvals = await fetchApprovals(entry)
    } catch {
      // Best-effort: a failed read hides approval UI until the next interval.
    }
    entry.approvals = approvals
    entry.fetchedAt = Date.now()
    entry.refreshing = null
  })()
  return entry.refreshing
}

/** Attaches the last batched approval read and schedules the next one; never issues a request inline. */
export function withCachedGitLabApproval(
  review: HostedReviewInfo,
  repoPath: string,
  connectionId: string | null,
  options: HostedReviewExecutionOptions
): HostedReviewInfo {
  const projectRef = review.gitlabProject
  if (review.provider !== 'gitlab' || review.state !== 'open' || !projectRef) {
    return review
  }
  const key = projectKey(repoPath, connectionId, projectRef)
  let entry = projects.get(key)
  if (!entry) {
    entry = {
      repoPath,
      projectRef,
      connectionId,
      options,
      iids: new Set(),
      approvals: new Map(),
      fetchedAt: 0,
      refreshing: null
    }
    projects.set(key, entry)
  }
  entry.options = options
  entry.iids.delete(review.number)
  entry.iids.add(review.number)
  if (entry.iids.size > MAX_TRACKED_IIDS) {
    entry.iids.delete(entry.iids.values().next().value ?? review.number)
  }
  if (!entry.refreshing && Date.now() - entry.fetchedAt >= MR_APPROVAL_REFRESH_INTERVAL_MS) {
    void refresh(entry)
  }
  const approval = entry.approvals.get(review.number)
  return approval ? { ...review, approval } : review
}

/** After approve/revoke, re-read now so the sidebar's follow-up refresh shows the change. */
export async function refreshGitLabApprovals(
  repoPath: string,
  connectionId: string | null,
  projectRef: ProjectRef
): Promise<void> {
  const entry = projects.get(projectKey(repoPath, connectionId, projectRef))
  if (entry) {
    // Why: an in-flight read may predate the mutation.
    await entry.refreshing
    await refresh(entry)
  }
}
