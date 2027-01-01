import { GITLAB_MERGE_LATEST_START_MS } from '#shared/gitlab/gitlab-merge-rpc-timeout'
import type { GitLabMergeMRResult } from '#shared/gitlab/gitlab-types'
import type { IssueSourcePreference } from '#shared/repository/repo-types'
import { acquire, release } from '../requests/glab-request-admission'
import {
  glabHostEnvOptions,
  glabHostnameArgs,
  glabProjectExecOptions,
  glabRepoExecOptions
} from '../projects/gitlab-project-ref-resolution'
import { glabExecFileAsync } from '../../git/command-runner/hosted-cli/glab-exec-file'
import type { LocalGitExecOptions } from '../projects/gitlab-known-host-probe'
import { encodedProject } from '../projects/project-path-encoding'
import type { ProjectRef } from '../projects/project-ref-parser'
import { withProjectRef } from './merge-request-project-resolution'
import { codeHostFailure } from '#shared/source-control/code-host-failure-copy'
import { errorMessage } from '#shared/errors/error-message'
import { invalidateReviewLookupsAfterPRMutation } from '../../github/pull-requests/refresh/pr-mutation-review-invalidation'

// Why: glab's MRCheckErrors refuses a no-op close/reopen with these fixed texts; every other
// failure, including "has already been merged", must surface.
const GLAB_MR_ALREADY_CLOSED = 'this merge request has been closed'
const GLAB_MR_ALREADY_OPEN = 'this merge request is already open'

export async function closeMR(
  repoPath: string,
  iid: number,
  preference?: IssueSourcePreference,
  connectionId?: string | null,
  projectRef?: ProjectRef | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<{ ok: true } | { ok: false; error: string }> {
  return withProjectRef<{ ok: true } | { ok: false; error: string }>(
    repoPath,
    preference,
    connectionId,
    projectRef,
    async (projectRef, repoFlag) => {
      await acquire()
      try {
        await glabExecFileAsync(['mr', 'close', String(iid), '-R', repoFlag], {
          ...glabRepoExecOptions(repoPath, connectionId, localGitOptions),
          ...glabHostEnvOptions(projectRef)
        })
        return { ok: true }
      } catch (err) {
        const msg = errorMessage(err)
        if (msg.toLowerCase().includes(GLAB_MR_ALREADY_CLOSED)) {
          return { ok: true }
        }
        return { ok: false, error: msg }
      } finally {
        release()
        // Even a failed write may have landed; later reads must not reuse an answer from before it.
        invalidateReviewLookupsAfterPRMutation(repoPath, connectionId)
      }
    },
    codeHostFailure('gitlab.projectUnresolved'),
    localGitOptions
  )
}

export async function reopenMR(
  repoPath: string,
  iid: number,
  preference?: IssueSourcePreference,
  connectionId?: string | null,
  projectRef?: ProjectRef | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<{ ok: true } | { ok: false; error: string }> {
  return withProjectRef<{ ok: true } | { ok: false; error: string }>(
    repoPath,
    preference,
    connectionId,
    projectRef,
    async (projectRef, repoFlag) => {
      await acquire()
      try {
        await glabExecFileAsync(['mr', 'reopen', String(iid), '-R', repoFlag], {
          ...glabRepoExecOptions(repoPath, connectionId, localGitOptions),
          ...glabHostEnvOptions(projectRef)
        })
        return { ok: true }
      } catch (err) {
        const msg = errorMessage(err)
        if (msg.toLowerCase().includes(GLAB_MR_ALREADY_OPEN)) {
          return { ok: true }
        }
        return { ok: false, error: msg }
      } finally {
        release()
        // Even a failed write may have landed; later reads must not reuse an answer from before it.
        invalidateReviewLookupsAfterPRMutation(repoPath, connectionId)
      }
    },
    codeHostFailure('gitlab.projectUnresolved'),
    localGitOptions
  )
}

// Why: while a pipeline runs, glab exits 0 after only enabling auto-merge; its wording differs by version.
const GLAB_MR_AUTO_MERGE_SET =
  /will merge when pipeline succeeds|will auto-merge|auto-merge enabled/i

const MR_HEAD_MOVED_MERGE_ERROR =
  'This merge request changed since you loaded it. Refresh and review the latest commits before merging.'
const MR_HEAD_UNCHECKED_MERGE_ERROR =
  "Nothing was merged, because Orca couldn't check this merge request for newer commits. Try again."
const MR_MERGE_TOO_LATE_ERROR =
  'Nothing was merged, because GitLab took too long to answer. Try again.'
const MR_MERGE_UNANSWERED_ERROR =
  "GitLab didn't answer in time. The merge may still have gone through, so check before you try again."

type MRMergeState = {
  sha?: string | null
  state?: string
  squash?: boolean
  /** Counts the project's and the target branch's rules too. Older GitLab omits it. */
  squash_on_merge?: boolean
}

const willSquash = (mr: MRMergeState): boolean => mr.squash_on_merge ?? mr.squash ?? false

/** Turns off the merge request's own squash option if it is on. Returns why the merge must not start, or null. */
async function refuseUnlessCommitsAreKept(
  callMR: (...args: string[]) => Promise<MRMergeState>,
  expectedHeadSha: string | null | undefined
): Promise<GitLabMergeMRResult | null> {
  const headMoved = (mr: MRMergeState): boolean => !!expectedHeadSha && mr.sha !== expectedHeadSha
  const current = await callMR().catch((err: unknown) => {
    throw new Error(`${MR_HEAD_UNCHECKED_MERGE_ERROR} (${errorMessage(err)})`)
  })
  // glab itself says "already merged".
  if (current.state === 'merged') {
    return null
  }
  if (headMoved(current)) {
    return { ok: false, error: MR_HEAD_MOVED_MERGE_ERROR }
  }
  if (!willSquash(current)) {
    return null
  }
  if (current.squash === false) {
    return codeHostFailure('gitlab.squashRequired')
  }
  let updated: MRMergeState
  try {
    updated = await callMR('-X', 'PUT', '-f', 'squash=false')
  } catch (err) {
    return codeHostFailure('gitlab.squashOffFailed', errorMessage(err))
  }
  if (willSquash(updated)) {
    // Where squashing is required, GitLab stores the change anyway and then refuses every plain merge.
    return callMR('-X', 'PUT', '-f', 'squash=true').then(
      () => codeHostFailure('gitlab.squashRequired'),
      () => codeHostFailure('gitlab.squashRequiredOptionLeftOff')
    )
  }
  return headMoved(updated) ? { ok: false, error: MR_HEAD_MOVED_MERGE_ERROR } : null
}

/**
 * `method`: undefined keeps the merge request's own squash option.
 * `expectedHeadSha`: the head the caller reviewed. GitLab refuses a merge or squash past it; a rebase checks it just before.
 */
export async function mergeMR(
  repoPath: string,
  iid: number,
  method: 'merge' | 'squash' | 'rebase' | undefined,
  preference?: IssueSourcePreference,
  connectionId?: string | null,
  projectRef?: ProjectRef | null,
  expectedHeadSha?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<GitLabMergeMRResult> {
  const startedAt = Date.now()
  return withProjectRef<GitLabMergeMRResult>(
    repoPath,
    preference,
    connectionId,
    projectRef,
    async (projectRef, repoFlag) => {
      await acquire()
      try {
        const methodFlag =
          method === 'squash' ? ['--squash'] : method === 'rebase' ? ['--rebase'] : []
        // --rebase replaces the head before merging, so --sha would refuse it.
        const headFlag = expectedHeadSha && method !== 'rebase' ? ['--sha', expectedHeadSha] : []
        if (method === 'merge' || method === 'rebase') {
          const refusal = await refuseUnlessCommitsAreKept(async (...args) => {
            const { stdout } = await glabExecFileAsync(
              [
                'api',
                ...glabHostnameArgs(projectRef, repoPath, connectionId, localGitOptions),
                ...args,
                `projects/${encodedProject(projectRef.path)}/merge_requests/${iid}`
              ],
              glabProjectExecOptions(repoPath, projectRef, connectionId, localGitOptions)
            )
            return JSON.parse(stdout)
          }, expectedHeadSha)
          if (refusal) {
            return refusal
          }
        }
        if (Date.now() - startedAt > GITLAB_MERGE_LATEST_START_MS) {
          return { ok: false, error: MR_MERGE_TOO_LATE_ERROR }
        }
        const { stdout } = await glabExecFileAsync(
          ['mr', 'merge', String(iid), '-R', repoFlag, '--yes', ...methodFlag, ...headFlag],
          {
            ...glabRepoExecOptions(repoPath, connectionId, localGitOptions),
            ...glabHostEnvOptions(projectRef)
          }
        ).catch((err: unknown) => {
          // Only a command that had started ends this way.
          throw errorMessage(err).endsWith(' timed out.')
            ? new Error(MR_MERGE_UNANSWERED_ERROR)
            : err
        })
        return GLAB_MR_AUTO_MERGE_SET.test(stdout) ? { ok: true, autoMerge: true } : { ok: true }
      } catch (err) {
        return { ok: false, error: errorMessage(err) }
      } finally {
        release()
        // Even a failed write may have landed; later reads must not reuse an answer from before it.
        invalidateReviewLookupsAfterPRMutation(repoPath, connectionId)
      }
    },
    codeHostFailure('gitlab.projectUnresolved'),
    localGitOptions
  )
}
