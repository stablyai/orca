import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { ghExecFileAsync } from '../../../git/command-runner/hosted-cli/gh-exec-file'
import { extractExecError } from '../../../git/command-runner/process-capture/exec-error'
import { codeHostReadExecutionScope } from '../../../source-control/code-host-read-execution-scope'
import {
  githubHostExecOptions,
  githubRepositoryWebHost
} from '../../repositories/github-repository-host'
import type { GitHubRepositoryIdentity as GitHubApiRepository } from '#shared/github/repositories/repository-identity'
import { parseGitHubRestResponse } from '../../api/github-rest-response'
import { noteRepositoryRateLimitResponse, noteRepositoryRateLimitSpend } from '../../api/rate-limit'
import type { GhExecOptions } from '../github-exec-scope'

export type GitHubGraphQLResponse = { payload: unknown; failure?: { error: unknown } }

export async function readGitHubGraphQLResponse(
  repository: GitHubApiRepository,
  options: GhExecOptions,
  query: string,
  variableArgs: string[]
): Promise<GitHubGraphQLResponse> {
  noteRepositoryRateLimitSpend(repository, 'graphql', 1, options)
  const args = [
    'api',
    'graphql',
    '--include',
    '-f',
    `query=${query}`,
    '-f',
    `owner=${repository.owner}`,
    '-f',
    `repo=${repository.repo}`,
    ...variableArgs
  ]
  let stdout: string
  let failure: { error: unknown } | undefined
  try {
    stdout = (await ghExecFileAsync(args, { ...options, ...githubHostExecOptions(repository) }))
      .stdout
  } catch (error) {
    failure = { error }
    stdout = extractExecError(error).stdout
  }
  const response = parseGitHubRestResponse(stdout)
  if (response) {
    noteRepositoryRateLimitResponse(repository, response, options)
    stdout = response.body
    if (failure && typeof failure.error === 'object' && failure.error) {
      // Error classifiers read stdout as the JSON body.
      Object.assign(failure.error, { stdout })
    }
  }
  try {
    return { payload: JSON.parse(stdout), failure }
  } catch {
    return { payload: undefined, failure }
  }
}

// Why: old GHES schemas lack WorkflowRun.event or Workflow.databaseId, and some tokens are denied
// workflowRun. Those credentials (by repository) read checks without it, so superseded runs stay.
const credentialsWithoutWorkflowRunByRepository = new Map<string, Set<string>>()
// Hashing the environment costs about 1 ms, so each continuation page reuses its read's hash.
const credentialByOptions = new WeakMap<GhExecOptions, string>()

function credentialScope(options: GhExecOptions): string {
  let scope = credentialByOptions.get(options)
  if (scope === undefined) {
    const { signal: _signal, host: _host, ...execOptions } = options
    scope = codeHostReadExecutionScope(execOptions)
    credentialByOptions.set(options, scope)
  }
  return scope
}

const MISSING_WORKFLOW_RUN_FIELD =
  /Field '(?:workflowRun|event|workflow|databaseId)' doesn't exist on type '(?:CheckSuite|WorkflowRun|Workflow)'/
const graphQLErrorsSchema = lazyZodSchema(() =>
  z.object({
    errors: z
      .array(
        z.object({
          type: z.string().nullish(),
          message: z.string().nullish(),
          path: z.array(z.union([z.string(), z.number()])).nullish()
        })
      )
      .nullish()
  })
)

export function readGitHubGraphQLErrors(payload: unknown) {
  const parsed = graphQLErrorsSchema.safeParse(payload)
  return parsed.success ? (parsed.data.errors ?? []) : []
}

function workflowRunUnavailable({ payload, failure }: GitHubGraphQLResponse): boolean {
  // gh exits nonzero whenever the response carries GraphQL errors.
  if (!failure) {
    return false
  }
  const errors = readGitHubGraphQLErrors(payload)
  return (
    errors.length > 0 &&
    errors.every(
      ({ type, message, path }) =>
        (type === 'FORBIDDEN' && path?.includes('workflowRun')) ||
        MISSING_WORKFLOW_RUN_FIELD.test(message ?? '')
    )
  )
}

/** Reads with `checkSuite.workflowRun` selected, once retrying without it when the host schema
 *  or credential rejects it; later reads of that repository with that credential skip it. */
export async function readWithWorkflowRunFallback(
  repository: GitHubApiRepository,
  options: GhExecOptions,
  read: (withWorkflowRun: boolean) => Promise<GitHubGraphQLResponse>
): Promise<GitHubGraphQLResponse> {
  const key =
    `${githubRepositoryWebHost(repository)}/${repository.owner}/${repository.repo}`.toLowerCase()
  if (credentialsWithoutWorkflowRunByRepository.get(key)?.has(credentialScope(options))) {
    return read(false)
  }
  const response = await read(true)
  if (!workflowRunUnavailable(response)) {
    return response
  }
  const denied = credentialsWithoutWorkflowRunByRepository.get(key) ?? new Set<string>()
  denied.add(credentialScope(options))
  credentialsWithoutWorkflowRunByRepository.set(key, denied)
  return read(false)
}
