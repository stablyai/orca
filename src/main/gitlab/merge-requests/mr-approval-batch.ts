import type {
  HostedReviewApproval,
  HostedReviewInfo
} from '#shared/source-control/hosted-review/hosted-review-contracts'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import {
  getHostedReviewLocalGitOptions,
  type HostedReviewExecutionOptions
} from '../../source-control/hosted-review-git-options'
import { acquire, release } from '../requests/glab-request-admission'
import { glabRunKey, type LocalGitExecOptions } from '../projects/gitlab-known-host-probe'
import { resolveAuthorizedGlabProjectRef } from '../projects/glab-host-trust'
import { glabProjectExecOptions } from '../projects/gitlab-project-ref-resolution'
import { glabExecFileAsync } from '../../git/command-runner/hosted-cli/glab-exec-file'
import type { ProjectRef } from '../projects/project-ref-parser'

/** One GraphQL read per project refreshes approval for every open MR shown, at most this often. */
const MR_APPROVAL_REFRESH_INTERVAL_MS = 30_000
// shortcut: tracks the 100 most recently shown MRs per project (one GraphQL page); page if more are shown.
const MAX_TRACKED_IIDS = 100
/** How long a review lookup waits for the read that follows an approve or revoke. */
const REREAD_WAIT_MS = 10_000

type ProjectApprovals = {
  repoPath: string
  projectRef: ProjectRef
  connectionId: string | null
  options: HostedReviewExecutionOptions
  iids: Set<number>
  approvals: Map<number, HostedReviewApproval>
  fetchedAt: number
  refreshing: Promise<void> | null
  /** The read that follows an approve or revoke; lookups wait for it. */
  rereading: Promise<void> | null
}

const projects = new Map<string, ProjectApprovals>()

// Keyed by project, and by where glab runs because each WSL distro has its own login.
function projectKey(
  repoPath: string,
  connectionId: string | null,
  projectRef: ProjectRef,
  localGitOptions: LocalGitExecOptions
): string {
  const runKey = glabRunKey(repoPath, connectionId, localGitOptions)
  return [runKey, repoPath, projectRef.host, projectRef.path].join('\0')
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
  const { repoPath, connectionId } = entry
  const localGitOptions = getHostedReviewLocalGitOptions(entry.options)
  const projectRef = await resolveAuthorizedGlabProjectRef(
    repoPath,
    entry.projectRef,
    connectionId,
    localGitOptions
  )
  if (!projectRef) {
    return new Map()
  }
  const iids = JSON.stringify([...entry.iids].map(String))
  const query = `query { currentUser { id } project(fullPath: ${JSON.stringify(projectRef.path)}) { mergeRequests(iids: ${iids}, first: ${MAX_TRACKED_IIDS}) { nodes { iid approvalsRequired approvalsLeft approvedBy { nodes { id } } userPermissions { canApprove } } } } }`
  await acquire()
  try {
    const { stdout } = await glabExecFileAsync(
      [
        'api',
        // The review names its host; the checkout's remote may have changed since.
        '--hostname',
        projectRef.host,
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
  const read = fetchApprovals(entry)
    // Best-effort: a failed read hides approval UI until the next interval.
    .catch(() => new Map<number, HostedReviewApproval>())
    .then((approvals) => {
      // A read replaced by a newer one may predate an approve or revoke.
      if (entry.refreshing === read) {
        entry.approvals = approvals
        entry.fetchedAt = Date.now()
        entry.refreshing = null
        entry.rereading = null
      }
    })
  entry.refreshing = read
  return read
}

/** Attaches the last batched approval read and schedules the next one; waits only for a read after approve or revoke. */
export async function withCachedGitLabApproval(
  review: HostedReviewInfo,
  repoPath: string,
  connectionId: string | null,
  options: HostedReviewExecutionOptions
): Promise<HostedReviewInfo> {
  const projectRef = review.gitlabProject
  if (review.provider !== 'gitlab' || review.state !== 'open' || !projectRef) {
    return review
  }
  const key = projectKey(
    repoPath,
    connectionId,
    projectRef,
    getHostedReviewLocalGitOptions(options)
  )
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
      refreshing: null,
      rereading: null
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
  if (entry.rereading) {
    await withTimeout(entry.rereading, REREAD_WAIT_MS, undefined)
  }
  const approval = entry.approvals.get(review.number)
  return approval ? { ...review, approval } : review
}

/** After approve or revoke: drops what was read before it and starts a new read, without waiting for it. */
export function rereadGitLabApprovals(
  repoPath: string,
  connectionId: string | null,
  projectRef: ProjectRef,
  localGitOptions: LocalGitExecOptions
): void {
  const entry = projects.get(projectKey(repoPath, connectionId, projectRef, localGitOptions))
  if (entry) {
    entry.approvals = new Map()
    entry.rereading = refresh(entry)
  }
}
