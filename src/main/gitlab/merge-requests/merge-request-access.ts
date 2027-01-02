import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import type {
  HostedReviewPropertiesParams,
  HostedReviewPropertiesResult,
  HostedReviewReviewer,
  HostedReviewReviewState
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
          author: z.object({ username: z.string() }).nullish(),
          reviewers: z
            .object({
              nodes: z.array(
                z
                  .object({
                    id: z.string(),
                    username: z.string(),
                    avatarUrl: z.string().nullish(),
                    mergeRequestInteraction: z
                      .object({ reviewState: z.string().nullish() })
                      .nullish()
                  })
                  .nullable()
              ),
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

const REVIEW_STATES: Record<string, HostedReviewReviewState> = {
  APPROVED: 'APPROVED',
  REQUESTED_CHANGES: 'CHANGES_REQUESTED',
  REVIEWED: 'COMMENTED'
}

function mapReviewers(
  nodes: ({
    id: string
    username: string
    avatarUrl?: string | null
    mergeRequestInteraction?: { reviewState?: string | null } | null
  } | null)[]
): HostedReviewReviewer[] | null {
  const out: HostedReviewReviewer[] = []
  for (const node of nodes) {
    // A reviewer GitLab won't show still counts in its full-replacement writes, so the set is unknown.
    if (!node) {
      return null
    }
    const id = Number(/^gid:\/\/gitlab\/User\/(\d+)$/.exec(node.id)?.[1])
    if (!Number.isSafeInteger(id) || id <= 0) {
      return null
    }
    const state = node.mergeRequestInteraction?.reviewState ?? ''
    out.push({
      kind: 'user',
      login: node.username,
      avatarUrl: node.avatarUrl ?? '',
      id,
      requested: true,
      state: REVIEW_STATES[state] ?? 'PENDING'
    })
  }
  return out
}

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
        author { username }
        reviewers(first: 100) {
          nodes { id username avatarUrl mergeRequestInteraction { reviewState } }
          pageInfo { hasNextPage }
        }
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
    const { userPermissions, allowsMultipleReviewers, labels, author, reviewers } =
      result.data.data.project.mergeRequest
    const people =
      reviewers && !reviewers.pageInfo.hasNextPage ? mapReviewers(reviewers.nodes) : null
    return {
      // Every id must parse: GitLab writes replace the whole reviewer set by id.
      ...(people ? { reviewers: people } : {}),
      author: author?.username ?? null,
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
