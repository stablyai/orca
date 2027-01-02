import type { GitLabMRUpdate } from '#shared/gitlab/gitlab-types'
import { classifiedFailure, codeHostFailure } from '#shared/source-control/code-host-failure-copy'
import { errorMessage } from '#shared/errors/error-message'
import { glabExecFileAsync } from '../../git/command-runner/hosted-cli/glab-exec-file'
import { isFullGitObjectId } from '../../git/refs/resolution/commit-object-ref'
import { invalidateReviewLookupsAfterPRMutation } from '../../github/pull-requests/refresh/pr-mutation-review-invalidation'
import type { LocalGitExecOptions } from '../projects/gitlab-known-host-probe'
import { resolveAuthorizedGlabProjectRef } from '../projects/glab-host-trust'
import { glabProjectExecOptions } from '../projects/gitlab-project-ref-resolution'
import { encodedProject } from '../projects/project-path-encoding'
import type { ProjectRef } from '../projects/project-ref-parser'
import { classifyGlabError } from '../requests/glab-error-classification'
import { acquire, release } from '../requests/glab-request-admission'
import { rereadGitLabApprovals } from './mr-approval-batch'

export async function setMRApproval(
  repoPath: string,
  iid: number,
  { approval, expectedHeadSha, ...otherUpdates }: GitLabMRUpdate,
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
  if (approval === 'approve' && !(expectedHeadSha && isFullGitObjectId(expectedHeadSha))) {
    return {
      ok: false,
      error: 'The reviewed commit is unknown. Refresh the merge request, then approve again.'
    }
  }
  if (!projectRef) {
    return codeHostFailure('gitlab.projectUnresolved')
  }
  const target = await resolveAuthorizedGlabProjectRef(
    repoPath,
    projectRef,
    connectionId,
    localGitOptions
  )
  if (!target) {
    return codeHostFailure('gitlab.projectUnresolved')
  }
  await acquire()
  try {
    // Why: explicit -X POST keeps this out of glab's transient-retry path (gh-idempotency.ts).
    await glabExecFileAsync(
      [
        'api',
        // The review names its host; the checkout's remote may have changed since.
        '--hostname',
        target.host,
        '-X',
        'POST',
        `projects/${encodedProject(target.path)}/merge_requests/${iid}/${approval}`,
        // GitLab refuses to approve once the head has moved past this commit.
        ...(approval === 'approve' ? ['-f', `sha=${expectedHeadSha}`] : [])
      ],
      glabProjectExecOptions(repoPath, target, connectionId, localGitOptions)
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
    rereadGitLabApprovals(repoPath, connectionId ?? null, projectRef, localGitOptions)
  }
}
