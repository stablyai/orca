import type { IssueSourcePreference } from '#shared/repository/repo-types'
import type { GitLabMRUpdate } from '#shared/gitlab/gitlab-types'
import { classifiedFailure, codeHostFailure } from '#shared/source-control/code-host-failure-copy'
import { errorMessage } from '#shared/errors/error-message'
import { glabExecFileAsync } from '../../git/command-runner/hosted-cli/glab-exec-file'
import { invalidateReviewLookupsAfterPRMutation } from '../../github/pull-requests/refresh/pr-mutation-review-invalidation'
import type { LocalGitExecOptions } from '../projects/gitlab-known-host-probe'
import { glabHostnameArgs, glabProjectExecOptions } from '../projects/gitlab-project-ref-resolution'
import { encodedProject } from '../projects/project-path-encoding'
import type { ProjectRef } from '../projects/project-ref-parser'
import { classifyGlabError } from '../requests/glab-error-classification'
import { acquire, release } from '../requests/glab-request-admission'
import { withProjectRef } from './merge-request-project-resolution'
import { refreshGitLabApprovals } from './mr-approval-batch'

export async function setMRApproval(
  repoPath: string,
  iid: number,
  { approval, expectedHeadSha, ...otherUpdates }: GitLabMRUpdate,
  preference: IssueSourcePreference | undefined,
  connectionId: string | null | undefined,
  projectRef: ProjectRef | null | undefined,
  localGitOptions: LocalGitExecOptions
): Promise<{ ok: true } | { ok: false; error: string }> {
  // The value names the endpoint below, and desktop IPC does not check it.
  if (approval !== 'approve' && approval !== 'unapprove') {
    return { ok: false, error: 'Unknown merge request approval action' }
  }
  if (Object.values(otherUpdates).some((value) => value !== undefined)) {
    return { ok: false, error: 'Approval cannot be combined with other merge request updates' }
  }
  return withProjectRef<{ ok: true } | { ok: false; error: string }>(
    repoPath,
    preference,
    connectionId,
    projectRef,
    async (projectRef) => {
      await acquire()
      try {
        // Why: explicit -X POST keeps this out of glab's transient-retry path (gh-idempotency.ts).
        await glabExecFileAsync(
          [
            'api',
            ...glabHostnameArgs(projectRef, repoPath, connectionId, localGitOptions),
            '-X',
            'POST',
            `projects/${encodedProject(projectRef.path)}/merge_requests/${iid}/${approval}`,
            // GitLab refuses to approve once the head has moved past this commit.
            ...(approval === 'approve' && expectedHeadSha ? ['-f', `sha=${expectedHeadSha}`] : [])
          ],
          glabProjectExecOptions(repoPath, projectRef, connectionId, localGitOptions)
        )
        return { ok: true }
      } catch (err) {
        const message = errorMessage(err)
        return /sha does not match head/i.test(message)
          ? codeHostFailure('gitlab.approvalHeadChanged')
          : classifiedFailure(classifyGlabError(message))
      } finally {
        release()
        // Even a failed write may have landed; later reads must not reuse an answer from before it.
        invalidateReviewLookupsAfterPRMutation(repoPath, connectionId)
        await refreshGitLabApprovals(repoPath, connectionId ?? null, projectRef)
      }
    },
    codeHostFailure('gitlab.projectUnresolved'),
    localGitOptions
  )
}
