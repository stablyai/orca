import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import type { GitHubRepositoryIdentity as GitHubApiRepository } from '../../../../shared/github/repositories/repository-identity'
import type { GhExecOptions } from '../github-exec-scope'
import type { PullRequestLookupData } from './pull-request-lookup-data'
import {
  collectPRCheckRollup,
  createPRCheckRollupPageReader,
  prCheckRollupCommitsSchema,
  prCheckRollupFields
} from '../check/pr-check-rollup'
import {
  readGitHubGraphQLResponse,
  readWithWorkflowRunFallback,
  type GitHubGraphQLResponse
} from '../check/pr-check-graphql-read'

const sidebarFields = (withWorkflowRun: boolean): string => `{
      number title state url updatedAt isDraft mergeable reviewDecision mergeStateStatus
      autoMergeRequest { enabledAt }
      baseRefName headRefName baseRefOid headRefOid isCrossRepository
      headRepositoryOwner { login }
      headRepository { name }
      ${prCheckRollupFields(undefined, false, withWorkflowRun)}
      stack { number size baseRefName }
      stackEntry { position }
      mergeQueueEntry { state }
}`

const sidebarQuery = (
  withWorkflowRun: boolean
): string => `query($owner: String!, $repo: String!, $number: Int!, $checksCursor: String, $suitesCursor: String) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) ${sidebarFields(withWorkflowRun)}
  }
}`

const errorsSchema = lazyZodSchema(() =>
  z
    .array(
      z.object({
        type: z.string().optional(),
        path: z.array(z.union([z.string(), z.number()])).optional()
      })
    )
    .optional()
)

const pullRequestSchema = lazyZodSchema(() =>
  z.object({
    number: z.number().int().positive(),
    title: z.string(),
    state: z.enum(['OPEN', 'CLOSED', 'MERGED']),
    url: z.string(),
    updatedAt: z.string(),
    isDraft: z.boolean(),
    mergeable: z.enum(['UNKNOWN', 'MERGEABLE', 'CONFLICTING']),
    reviewDecision: z.enum(['APPROVED', 'CHANGES_REQUESTED', 'REVIEW_REQUIRED']).nullable(),
    mergeStateStatus: z.string().nullable(),
    autoMergeRequest: z.object({ enabledAt: z.string() }).nullable(),
    baseRefName: z.string(),
    headRefName: z.string(),
    baseRefOid: z.string().nullable(),
    headRefOid: z.string().nullable(),
    isCrossRepository: z.boolean().optional(),
    headRepositoryOwner: z.object({ login: z.string() }).nullable(),
    headRepository: z.object({ name: z.string() }).nullable(),
    commits: z.unknown(),
    stack: z.unknown().optional(),
    stackEntry: z.unknown().optional(),
    mergeQueueEntry: z.object({ state: z.string() }).nullable().optional()
  })
)
const stackSchema = lazyZodSchema(() =>
  z.object({
    number: z.number().int().positive(),
    size: z.number().int().positive(),
    baseRefName: z.string().trim().min(1)
  })
)
const stackEntrySchema = lazyZodSchema(() => z.object({ position: z.number().int().positive() }))
const envelopeSchema = lazyZodSchema(() =>
  z.object({
    data: z.object({ repository: z.object({ pullRequest: pullRequestSchema }) }),
    errors: errorsSchema
  })
)
const missingEnvelopeSchema = lazyZodSchema(() =>
  z.object({
    data: z.object({ repository: z.object({ pullRequest: z.null() }) }),
    errors: errorsSchema
  })
)
const batchEnvelopeSchema = lazyZodSchema(() =>
  z.object({
    data: z.object({ repository: z.record(z.string(), z.unknown()) }),
    errors: errorsSchema
  })
)

export type PullRequestSidebarResponse = GitHubGraphQLResponse

export async function readPullRequestSidebarFirstPages(
  repository: GitHubApiRepository,
  numbers: readonly number[],
  options: GhExecOptions
): Promise<(PullRequestSidebarResponse | undefined)[]> {
  const aliases = numbers.map((_, index) => `pr${index}`)
  const variables = numbers.map((_, index) => `$number${index}: Int!`).join(', ')
  const numberArgs = numbers.flatMap((number, index) => ['-F', `number${index}=${number}`])
  const response = await readWithWorkflowRunFallback(repository, options, (withWorkflowRun) => {
    const selections = aliases.map(
      (alias, index) =>
        `${alias}: pullRequest(number: $number${index}) ${sidebarFields(withWorkflowRun)}`
    )
    return readGitHubGraphQLResponse(
      repository,
      options,
      `query($owner: String!, $repo: String!, ${variables}, $checksCursor: String, $suitesCursor: String) {
      repository(owner: $owner, name: $repo) { ${selections.join('\n')} }
    }`,
      numberArgs
    )
  })
  const parsed = batchEnvelopeSchema.safeParse(response.payload)
  const errors = parsed.success ? (parsed.data.errors ?? []) : []
  if (
    !parsed.success ||
    errors.some(
      ({ path }) =>
        path?.[0] !== 'repository' || typeof path[1] !== 'string' || !aliases.includes(path[1])
    )
  ) {
    if (response.failure) {
      throw response.failure.error
    }
    return []
  }
  return aliases.map((alias) => ({
    payload: {
      data: { repository: { pullRequest: parsed.data.data.repository[alias] } },
      errors: errors
        .filter(({ path }) => path?.[1] === alias)
        .map(({ type, path }) => ({
          type,
          path: ['repository', 'pullRequest', ...(path?.slice(2) ?? [])]
        }))
    }
  }))
}

export async function readPullRequestSidebarQuery(
  repository: GitHubApiRepository,
  number: number,
  options: GhExecOptions,
  checkPageLimit?: number
): Promise<PullRequestLookupData | null | undefined> {
  if (repository.host?.toLowerCase() !== 'github.com') {
    return undefined
  }
  const response = await readWithWorkflowRunFallback(repository, options, (withWorkflowRun) =>
    readGitHubGraphQLResponse(repository, options, sidebarQuery(withWorkflowRun), [
      '-F',
      `number=${number}`
    ])
  )
  return parsePullRequestSidebarResponse(repository, number, options, response, checkPageLimit)
}

export async function parsePullRequestSidebarResponse(
  repository: GitHubApiRepository,
  number: number,
  options: GhExecOptions,
  response: PullRequestSidebarResponse,
  checkPageLimit?: number
): Promise<PullRequestLookupData | null | undefined> {
  const missing = missingEnvelopeSchema.safeParse(response.payload)
  if (
    missing.success &&
    missing.data.errors?.length &&
    missing.data.errors.every(
      ({ type, path }) =>
        type === 'NOT_FOUND' &&
        path?.length === 2 &&
        path[0] === 'repository' &&
        path[1] === 'pullRequest'
    )
  ) {
    return null
  }
  const parsed = envelopeSchema.safeParse(response.payload)
  if (!parsed.success) {
    if (response.failure) {
      throw response.failure.error
    }
    return undefined
  }
  const envelope = parsed.data
  const errors = envelope.errors ?? []
  const stackErrors = errors.filter(
    ({ path }) => path?.[2] === 'stack' || path?.[2] === 'stackEntry'
  )
  const mergeQueueErrors = errors.filter(({ path }) => path?.[2] === 'mergeQueueEntry')
  if (
    errors.some(
      ({ path }) =>
        path?.[0] !== 'repository' ||
        path[1] !== 'pullRequest' ||
        (path[2] !== 'stack' &&
          path[2] !== 'stackEntry' &&
          path[2] !== 'mergeQueueEntry' &&
          path[2] !== 'commits')
    )
  ) {
    if (response.failure) {
      throw response.failure.error
    }
    return undefined
  }
  const pr = envelope.data.repository.pullRequest
  if (pr.number !== number) {
    return undefined
  }
  let statusCheckRollup: unknown[] | undefined
  try {
    if (!pr.headRefOid || errors.some(({ path }) => path?.[2] === 'commits')) {
      throw new Error('Missing PR head')
    }
    statusCheckRollup = await collectPRCheckRollup(
      {
        number: pr.number,
        headRefOid: pr.headRefOid,
        commits: prCheckRollupCommitsSchema.parse(pr.commits)
      },
      createPRCheckRollupPageReader(repository, number, options),
      checkPageLimit
    )
  } catch {
    // Metadata remains usable when complete checks need REST recovery.
  }
  const stack = stackSchema.safeParse(pr.stack)
  const entry = stackEntrySchema.safeParse(pr.stackEntry)
  const validStack = stack.success && entry.success && entry.data.position <= stack.data.size
  const stackMetadataChecked =
    stackErrors.length === 0 && ((pr.stack === null && pr.stackEntry === null) || validStack)
  const { commits: _commits, stackEntry: _stackEntry, mergeQueueEntry, ...metadata } = pr
  const inMergeQueue =
    mergeQueueErrors.length === 0 && mergeQueueEntry !== undefined
      ? mergeQueueEntry !== null
      : undefined
  return {
    ...metadata,
    baseRefOid: pr.baseRefOid ?? undefined,
    headRefOid: pr.headRefOid ?? undefined,
    statusCheckRollup: statusCheckRollup ?? [],
    checksUnavailable: statusCheckRollup === undefined,
    ...(inMergeQueue !== undefined ? { inMergeQueue } : {}),
    stackMetadataChecked,
    stack:
      stackMetadataChecked && validStack
        ? {
            number: stack.data.number,
            size: stack.data.size,
            position: entry.data.position,
            baseRefName: stack.data.baseRefName
          }
        : undefined
  }
}
