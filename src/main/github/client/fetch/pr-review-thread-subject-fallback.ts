import type { GitHubRepositoryIdentity as GitHubApiRepository } from '../../../../shared/github/repositories/repository-identity'
import { githubRepositoryWebHost } from '../../repositories/github-repository-host'
import { extractGraphqlErrors } from '../../project-view/project-error-classification'
import type { PRConversationField } from './pr-review-threads-query'

type ReviewThreadsRead = { stdout: string; failed: boolean }

const PAIR_BY_FIELD = new Map<string | undefined, PRConversationField>([
  ['isOutdated', 'threadSubject'],
  ['subjectType', 'threadSubject'],
  ['isMinimized', 'hiddenComment'],
  ['minimizedReason', 'hiddenComment']
])
const MISSING_FIELD =
  /^Field '(\w+)' doesn't exist on type '(?:IssueComment|PullRequestReview|PullRequestReviewThread)'$/

// Why: a GitHub Enterprise schema without a field rejects the whole query, which would lose every thread.
const rejectedFieldsByHost = new Map<string, Set<PRConversationField>>()

function rejectedFields({ stdout, failed }: ReviewThreadsRead): PRConversationField[] {
  // gh exits nonzero whenever the response carries GraphQL errors.
  const errors = failed ? extractGraphqlErrors('', stdout) : []
  const fields = errors.flatMap(
    ({ message }) => PAIR_BY_FIELD.get(MISSING_FIELD.exec(message ?? '')?.[1]) ?? []
  )
  return fields.length === errors.length ? fields : []
}

/** Reads the conversation, retrying without the optional fields the host schema lacks. */
export async function readWithRejectedFieldFallback(
  repository: GitHubApiRepository,
  read: (without: ReadonlySet<PRConversationField>) => Promise<ReviewThreadsRead>
): Promise<{ stdout: string; without: ReadonlySet<PRConversationField> }> {
  const host = githubRepositoryWebHost(repository).toLowerCase()
  let without = rejectedFieldsByHost.get(host) ?? new Set()
  for (;;) {
    const response = await read(without)
    const rejected = rejectedFields(response).filter((field) => !without.has(field))
    if (rejected.length === 0) {
      return { stdout: response.stdout, without }
    }
    without = new Set([...without, ...rejected])
    rejectedFieldsByHost.set(host, without)
  }
}
