import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import type {
  HostedReviewPropertiesParams,
  HostedReviewPropertiesResult
} from '#shared/rpc-contract/source-control/hosted-review-params'
import { glabExecFileAsync } from '../../git/command-runner/hosted-cli/glab-exec-file'
import { glabHostnameArgs, glabProjectExecOptions } from '../projects/gitlab-project-ref-resolution'
import type { LocalGitExecOptions } from '../projects/gitlab-known-host-probe'
import { acquire, release } from '../requests/glab-request-admission'
import { resolveExactGitLabReviewProject } from './merge-request-project-resolution'

const reviewAccessResponse = lazyZodSchema(() =>
  z.object({
    errors: z.array(z.unknown()).length(0).optional(),
    data: z.object({
      project: z.object({
        mergeRequest: z.object({
          iid: z.string(),
          allowsMultipleReviewers: z.boolean(),
          labels: z
            .object({
              nodes: z.array(z.object({ title: z.string(), color: z.string() })),
              pageInfo: z.object({ hasNextPage: z.boolean() })
            })
            .nullish(),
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
  localGitOptions: LocalGitExecOptions = {}
): Promise<HostedReviewPropertiesResult> {
  const project = await resolveExactGitLabReviewProject(
    repoPath,
    projectRef,
    connectionId,
    localGitOptions
  )
  if (!project) {
    throw new Error('Could not resolve the GitLab merge request project.')
  }
  const query = `query {
    project(fullPath: ${JSON.stringify(project.path)}) {
      mergeRequest(iid: ${JSON.stringify(String(number))}) {
        iid allowsMultipleReviewers userPermissions { updateMergeRequest adminMergeRequest }
        labels(first: 100) { nodes { title color } pageInfo { hasNextPage } }
      }
    }
  }`
  await acquire()
  try {
    const { stdout } = await glabExecFileAsync(
      [
        'api',
        ...glabHostnameArgs(project, repoPath, connectionId, localGitOptions),
        'graphql',
        '-f',
        `query=${query}`
      ],
      {
        ...glabProjectExecOptions(repoPath, project, connectionId, localGitOptions),
        idempotent: true
      }
    )
    const invalidReply = new Error('Could not read access for this GitLab merge request.')
    let payload: unknown
    try {
      payload = JSON.parse(stdout)
    } catch {
      throw invalidReply
    }
    const result = reviewAccessResponse.safeParse(payload)
    if (!result.success || result.data.data.project.mergeRequest.iid !== String(number)) {
      throw invalidReply
    }
    const { userPermissions, allowsMultipleReviewers, labels } =
      result.data.data.project.mergeRequest
    return {
      // A list that doesn't fit one page is left out rather than shown incomplete.
      ...(labels && !labels.pageInfo.hasNextPage
        ? { labels: labels.nodes.map(({ title, color }) => ({ name: title, color })) }
        : {}),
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
