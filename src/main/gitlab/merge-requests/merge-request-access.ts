import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type {
  HostedReviewPropertiesParams,
  HostedReviewPropertiesResult
} from '../../../shared/rpc-contract/source-control/hosted-review-params'
import { glabExecFileAsync } from '../../git/command-runner/hosted-cli/glab-exec-file'
import { glabRepoExecOptions } from '../projects/gitlab-project-ref-resolution'
import type { LocalGitExecOptions } from '../projects/gitlab-known-host-probe'
import { acquire, release } from '../requests/glab-request-admission'

const reviewAccessResponse = lazyZodSchema(() =>
  z.object({
    errors: z.array(z.unknown()).length(0).optional(),
    data: z.object({
      project: z.object({
        mergeRequest: z.object({
          iid: z.string(),
          allowsMultipleReviewers: z.boolean(),
          userPermissions: z.object({
            updateMergeRequest: z.boolean(),
            adminMergeRequest: z.boolean()
          })
        })
      })
    })
  })
)

export async function readGitLabReviewAccess(
  repoPath: string,
  { projectRef, number }: Extract<HostedReviewPropertiesParams['target'], { provider: 'gitlab' }>,
  connectionId: string | null,
  localGitOptions?: LocalGitExecOptions
): Promise<HostedReviewPropertiesResult> {
  const query = `query {
    project(fullPath: ${JSON.stringify(projectRef.path)}) {
      mergeRequest(iid: ${JSON.stringify(String(number))}) {
        iid allowsMultipleReviewers userPermissions { updateMergeRequest adminMergeRequest }
      }
    }
  }`
  await acquire()
  try {
    const { stdout } = await glabExecFileAsync(
      ['api', '--hostname', projectRef.host, 'graphql', '-f', `query=${query}`],
      { ...glabRepoExecOptions(repoPath, connectionId, localGitOptions), idempotent: true }
    )
    const result = reviewAccessResponse.safeParse(JSON.parse(stdout))
    if (!result.success || result.data.data.project.mergeRequest.iid !== String(number)) {
      throw new Error('Could not read access for this GitLab merge request.')
    }
    const { userPermissions, allowsMultipleReviewers } = result.data.data.project.mergeRequest
    return {
      canClose: userPermissions.updateMergeRequest,
      canReopen: userPermissions.updateMergeRequest,
      canChangeDraft: userPermissions.updateMergeRequest,
      canEditLabels: userPermissions.adminMergeRequest,
      canRequestReviewers: userPermissions.adminMergeRequest,
      allowsMultipleReviewers
    }
  } finally {
    release()
  }
}
