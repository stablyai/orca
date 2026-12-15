import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import type {
  GitHubAssignableUser,
  GitHubPRFileViewedState
} from '../../../../shared/github/pull-requests/pull-request-types'
import { extractExecError } from '../../../git/command-runner/process-capture/exec-error'
import { ghExecFileAsync } from '../../../git/command-runner/hosted-cli/gh-exec-file'
import {
  ghRepoExecOptions,
  githubRepoContext,
  type LocalGitExecOptions
} from '../../repositories/github-repository-identity'

import { githubHostExecOptions } from '../../repositories/github-repository-host'
import type { GitHubRepositoryIdentity as GitHubApiRepository } from '../../../../shared/github/repositories/repository-identity'
import { noteRepositoryRateLimitSpend, repositoryRateLimitGuard } from '../../api/rate-limit'
import { getWorkItemParticipants } from '../../work-items/work-item-participants'
import { githubBodyImageCandidates } from '../../attachments/body-image-urls'
import { rememberPRMergeBase } from './pull-request-file-contents'
import type { PRDetailMetadata } from './pull-request-file-data'

function detailContextQuery(includeContext: boolean): string {
  const context = includeContext
    ? `pullRequest(number: $number) {
      body headRefOid baseRefOid state
      commits(first: 16) {
        totalCount
        nodes { commit { oid parents(first: 1) { totalCount nodes { oid } } } }
      }
      participants(first: 100) {
        nodes { login avatarUrl(size: 48) ... on User { name } }
      }
    }`
    : ''
  return `query($owner: String!, $repo: String!, $number: Int!, $after: String) {
  repository(owner: $owner, name: $repo) {
    ${context}
    viewedPullRequest: pullRequest(number: $number) {
      id
      files(first: 100, after: $after) {
        pageInfo { hasNextPage endCursor }
        nodes { path viewerViewedState }
      }
    }
  }
}`
}

const envelopeSchema = lazyZodSchema(() =>
  z.object({
    data: z
      .object({
        repository: z
          .object({
            pullRequest: z.record(z.string(), z.unknown()).nullish(),
            viewedPullRequest: z.record(z.string(), z.unknown()).nullish()
          })
          .nullish()
      })
      .nullish(),
    errors: z
      .array(z.object({ path: z.array(z.union([z.string(), z.number()])).optional() }))
      .optional()
  })
)
const participantsSchema = lazyZodSchema(() =>
  z.object({
    nodes: z.array(
      z.object({ login: z.string(), avatarUrl: z.string(), name: z.string().nullish() }).nullable()
    )
  })
)
const metadataSchema = lazyZodSchema(() =>
  z.object({
    body: z.string(),
    headRefOid: z.string().min(1),
    baseRefOid: z.string().min(1)
  })
)
const linearHistorySchema = lazyZodSchema(() => {
  const oid = z.string().regex(/^[0-9a-f]{40}$/i)
  return z.object({
    totalCount: z.number(),
    nodes: z.array(
      z.object({
        commit: z.object({
          oid,
          parents: z.object({ totalCount: z.literal(1), nodes: z.tuple([z.object({ oid })]) })
        })
      })
    )
  })
})

// Only a complete, single-parent chain back from the head proves where the branch diverged.
function linearMergeBase(commits: unknown, headSha: string): string | undefined {
  const history = linearHistorySchema.safeParse(commits)
  if (
    !history.success ||
    history.data.totalCount !== history.data.nodes.length ||
    !history.data.totalCount
  ) {
    return undefined
  }
  let current = headSha
  for (const { commit } of history.data.nodes.toReversed()) {
    if (commit.oid !== current) {
      return undefined
    }
    current = commit.parents.nodes[0].oid
  }
  return current
}

const filesSchema = lazyZodSchema(() =>
  z.object({
    id: z.string(),
    files: z.object({
      pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullish() }),
      nodes: z.array(
        z
          .object({
            path: z.string(),
            viewerViewedState: z.enum(['VIEWED', 'UNVIEWED', 'DISMISSED']).nullable()
          })
          .nullable()
      )
    })
  })
)

export type PRFileViewedStatesResult = {
  pullRequestId: string
  viewedStates: Map<string, GitHubPRFileViewedState>
}
type PRDetailContext = {
  participants: GitHubAssignableUser[]
  viewedStates: PRFileViewedStatesResult | null
  metadata?: PRDetailMetadata
}

function sourceFailed(
  envelope: z.infer<typeof envelopeSchema>,
  alias: 'pullRequest' | 'viewedPullRequest',
  ...fields: string[]
): boolean {
  return Boolean(
    envelope.errors?.some(
      ({ path }) =>
        !path?.length ||
        path[0] !== 'repository' ||
        (path[1] !== 'pullRequest' && path[1] !== 'viewedPullRequest') ||
        (path[1] === alias &&
          (path.length < 3 || (typeof path[2] === 'string' && fields.includes(path[2]))))
    )
  )
}

async function readPRDetailContext(
  repoPath: string,
  prNumber: number,
  repository: GitHubApiRepository | null,
  connectionId: string | null | undefined,
  localGitOptions: LocalGitExecOptions
): Promise<Partial<PRDetailContext>> {
  if (!repository) {
    return {}
  }
  const ghOptions = {
    ...ghRepoExecOptions(githubRepoContext(repoPath, connectionId, localGitOptions)),
    ...githubHostExecOptions(repository)
  }
  const result: Partial<PRDetailContext> = {}
  const viewedStates = new Map<string, GitHubPRFileViewedState>()
  let after: string | null = null
  try {
    for (let fetched = 0; fetched < 300; fetched += 100) {
      if (repositoryRateLimitGuard(repository, 'graphql', ghOptions).blocked) {
        break
      }
      const firstPage = fetched === 0
      const args = [
        'api',
        'graphql',
        '-f',
        `query=${detailContextQuery(firstPage)}`,
        '-f',
        `owner=${repository.owner}`,
        '-f',
        `repo=${repository.repo}`,
        '-F',
        `number=${prNumber}`
      ]
      if (after) {
        args.push('-f', `after=${after}`)
      }
      noteRepositoryRateLimitSpend(repository, 'graphql', 1, ghOptions)
      let stdout: string
      try {
        stdout = (await ghExecFileAsync(args, ghOptions)).stdout
      } catch (error) {
        const partial = extractExecError(error).stdout
        if (!partial) {
          throw error
        }
        stdout = partial
      }
      const envelope = envelopeSchema.parse(JSON.parse(stdout))
      const pr = envelope.data?.repository?.pullRequest
      if (firstPage) {
        const participants = participantsSchema.safeParse(pr?.participants)
        if (participants.success && !sourceFailed(envelope, 'pullRequest', 'participants')) {
          result.participants = participants.data.nodes.flatMap((user) =>
            user?.login ? [{ ...user, name: user.name ?? null }] : []
          )
        }
        const metadata = metadataSchema.safeParse(pr)
        if (
          metadata.success &&
          pr?.state === 'OPEN' &&
          !sourceFailed(envelope, 'pullRequest', 'headRefOid', 'baseRefOid', 'state', 'commits')
        ) {
          const { baseRefOid, headRefOid } = metadata.data
          const mergeBase = linearMergeBase(pr.commits, headRefOid)
          if (mergeBase) {
            rememberPRMergeBase(repository, baseRefOid, headRefOid, mergeBase)
          }
        }
        // Attachment URLs still need the rendered body from the REST read.
        if (
          metadata.success &&
          !sourceFailed(envelope, 'pullRequest', 'body', 'headRefOid', 'baseRefOid') &&
          githubBodyImageCandidates(metadata.data.body).size === 0
        ) {
          const { body, headRefOid, baseRefOid } = metadata.data
          result.metadata = { body, headSha: headRefOid, baseSha: baseRefOid }
        }
      }
      const files = filesSchema.safeParse(envelope.data?.repository?.viewedPullRequest)
      if (!files.success || sourceFailed(envelope, 'viewedPullRequest', 'files', 'id')) {
        break
      }
      for (const file of files.data.files.nodes) {
        if (file?.path && file.viewerViewedState) {
          viewedStates.set(file.path, file.viewerViewedState)
        }
      }
      const page = files.data.files.pageInfo
      if (!page.hasNextPage || fetched === 200) {
        result.viewedStates = { pullRequestId: files.data.id, viewedStates }
        break
      }
      if (!page.endCursor || page.endCursor === after) {
        break
      }
      after = page.endCursor
    }
  } catch {
    // A failed file page must not discard participants from the first page.
  }
  return result
}

export async function getPRDetailContext(
  repoPath: string,
  prNumber: number,
  repository: GitHubApiRepository | null,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<PRDetailContext> {
  const context = await readPRDetailContext(
    repoPath,
    prNumber,
    repository,
    connectionId,
    localGitOptions
  )
  const participants =
    context.participants ??
    (await getWorkItemParticipants(
      repoPath,
      { number: prNumber, type: 'pr' },
      repository,
      connectionId,
      localGitOptions
    ))
  return {
    participants,
    viewedStates: context.viewedStates ?? null,
    metadata: context.metadata
  }
}
