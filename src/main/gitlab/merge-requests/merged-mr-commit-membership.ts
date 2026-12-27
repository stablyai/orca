import { createHash } from 'node:crypto'
import {
  COMMIT_ID_SET_RETENTION,
  MergedReviewMembershipMemo,
  type MergedReviewCommitMembership
} from '../../source-control/merged-review-membership-memo'
import { codeHostReadExecutionScope } from '../../source-control/code-host-read-execution-scope'
import { consumeGitLabPages } from '../requests/gitlab-paginated-list'
import { readGlabViewer } from '../requests/gitlab-auth-and-rate-limit'
import {
  glabHostnameArgs,
  glabProjectExecOptions,
  glabRepoExecOptions
} from '../projects/gitlab-project-ref-resolution'
import type { LocalGitExecOptions } from '../projects/gitlab-known-host-probe'
import type { ProjectRef } from '../projects/project-ref-parser'
import { encodedProject } from '../projects/project-path-encoding'
import { mergedReviewHeadIsEquivalent } from '../../source-control/merged-review-head-equivalence'

const membershipMemo = new MergedReviewMembershipMemo(COMMIT_ID_SET_RETENTION)
// Why: polling must not spawn `glab api user` per lookup; a user refresh re-reads after an account switch.
const viewers = new MergedReviewMembershipMemo<number | null>({
  weight: () => 1,
  maxWeight: 64,
  ttl: (id) => (id === null ? 60_000 : 15 * 60_000)
})
const digest = (parts: unknown[]) =>
  createHash('sha256').update(JSON.stringify(parts)).digest('hex')
const oid = (value: unknown): string | null =>
  typeof value === 'string' && /^[0-9a-f]{40,64}$/i.test(value) ? value.toLowerCase() : null

type MembershipTarget = {
  repoPath: string
  project: ProjectRef
  connectionId?: string | null
  localGitOptions: LocalGitExecOptions
}

function targetKey(args: MembershipTarget): string {
  return digest([
    'gitlab',
    args.project.host.trim().toLowerCase(),
    codeHostReadExecutionScope({
      ...glabRepoExecOptions(args.repoPath, args.connectionId, args.localGitOptions),
      connectionId: args.connectionId ?? null
    })
  ])
}

export function forgetMergedMRCommitMembership(
  args: MembershipTarget & { targetProjectId: number }
): void {
  const prefix = `${targetKey(args)}:${args.targetProjectId}:`
  membershipMemo.discardWhere((key) => key.startsWith(prefix))
}

function revisionKey(headSha: unknown, diffRefs: unknown): (string | null)[] | null {
  const head = oid(headSha)
  if (!head) {
    return null
  }
  if (diffRefs === undefined || diffRefs === null) {
    return [head, null, null, null]
  }
  if (typeof diffRefs !== 'object' || Array.isArray(diffRefs)) {
    return null
  }
  const refs = [
    'head_sha' in diffRefs ? diffRefs.head_sha : undefined,
    'base_sha' in diffRefs ? diffRefs.base_sha : undefined,
    'start_sha' in diffRefs ? diffRefs.start_sha : undefined
  ]
  const parts = refs.map((value) => (value == null ? null : oid(value)))
  if (refs.some((value, i) => value != null && !parts[i])) {
    return null
  }
  if (parts[0] && parts[0] !== head) {
    return null
  }
  return [head, ...parts]
}

type MRCommitMembershipArgs = MembershipTarget & {
  targetProjectId: number
  iid: number
  headOid: string
  revisionHeadSha?: string
  diffRefs?: unknown
  userRefresh?: boolean
}

/** Whether GitLab lists headOid among the MR's commits; the list is memoized per MR revision. */
export async function mrCommitsIncludeHead(args: MRCommitMembershipArgs): Promise<boolean> {
  const options = glabRepoExecOptions(args.repoPath, args.connectionId, args.localGitOptions)
  const scope = codeHostReadExecutionScope({ ...options, connectionId: args.connectionId ?? null })
  const viewer = await viewers.read(
    digest([args.project.host.toLowerCase(), scope]),
    async () => {
      try {
        const data = await readGlabViewer(
          glabHostnameArgs(args.project, args.repoPath, args.connectionId, args.localGitOptions),
          glabProjectExecOptions(
            args.repoPath,
            args.project,
            args.connectionId,
            args.localGitOptions
          )
        )
        return typeof data.id === 'number' && Number.isSafeInteger(data.id) && data.id > 0
          ? data.id
          : null
      } catch {
        return null
      }
    },
    { bypass: args.userRefresh }
  )
  const load = async (): Promise<ReadonlySet<string>> => {
    const ids = new Set<string>()
    await consumeGitLabPages<{ id?: unknown }>(
      args.repoPath,
      args.project,
      `projects/${encodedProject(args.project.path)}/merge_requests/${args.iid}/commits`,
      args.connectionId,
      args.localGitOptions,
      (page) => {
        for (const commit of page) {
          const id = oid(commit?.id)
          if (!id) {
            throw new Error('Invalid GitLab merge request commits')
          }
          ids.add(id)
        }
      }
    )
    return ids
  }
  const revision = revisionKey(args.revisionHeadSha, args.diffRefs)
  // Uncertain bookkeeping never refuses the authorized complete read.
  const ids =
    viewer === null || revision === null
      ? await load()
      : await membershipMemo.read(
          `${targetKey(args)}:${args.targetProjectId}:${digest([viewer, args.iid, revision])}`,
          load,
          { refreshFailed: args.userRefresh }
        )
  return ids.has(args.headOid.toLowerCase())
}

export async function mergedMRContainsHead(
  args: MRCommitMembershipArgs & { baseRefName?: string }
): Promise<MergedReviewCommitMembership> {
  if (await mrCommitsIncludeHead(args)) {
    return 'contained'
  }
  // A local rebase mints a SHA GitLab never saw; prove it adds nothing beyond the merged MR.
  const equivalent = await mergedReviewHeadIsEquivalent({
    repoPath: args.repoPath,
    connectionId: args.connectionId,
    localGitOptions: args.localGitOptions,
    reviewHeadOid: args.revisionHeadSha,
    baseBranchName: args.baseRefName,
    headOid: args.headOid
  })
  return equivalent ? 'contained' : 'not-contained'
}
