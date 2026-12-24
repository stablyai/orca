import type { GitHubRepositoryIdentity as GitHubApiRepository } from '../../../../shared/github/repositories/repository-identity'
import { githubRepositoryWebHost } from '../../repositories/github-repository-host'
import { extractGraphqlErrors } from '../../project-view/project-error-classification'

type ReviewThreadsRead = { stdout: string; failed: boolean }

// Why: a GitHub Enterprise schema without these fields rejects the whole query, which would lose every thread.
const hostsWithoutThreadSubject = new Set<string>()
const MISSING_THREAD_SUBJECT_FIELD =
  /^Field '(?:isOutdated|subjectType|isMinimized|minimizedReason)' doesn't exist on type 'PullRequestReview(?:Thread)?'$/

function lacksThreadSubject({ stdout, failed }: ReviewThreadsRead): boolean {
  // gh exits nonzero whenever the response carries GraphQL errors.
  const errors = failed ? extractGraphqlErrors('', stdout) : []
  return (
    errors.length > 0 &&
    errors.every(({ message }) => MISSING_THREAD_SUBJECT_FIELD.test(message ?? ''))
  )
}

/** Reads review threads with their subject type, once retrying without it when the host schema lacks it. */
export async function readWithThreadSubjectFallback(
  repository: GitHubApiRepository,
  read: (withThreadSubject: boolean) => Promise<ReviewThreadsRead>
): Promise<{ stdout: string; withThreadSubject: boolean }> {
  const host = githubRepositoryWebHost(repository).toLowerCase()
  if (!hostsWithoutThreadSubject.has(host)) {
    const response = await read(true)
    if (!lacksThreadSubject(response)) {
      return { stdout: response.stdout, withThreadSubject: true }
    }
    hostsWithoutThreadSubject.add(host)
  }
  return { stdout: (await read(false)).stdout, withThreadSubject: false }
}
