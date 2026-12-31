import type {
  GitHubDescriptionEdit,
  GitHubIssueCloseReason,
  GitHubIssueUpdate,
  GitHubIssueUpdateResult
} from '#shared/work-items/issue-mutation-types'
import type { IssueSourcePreference } from '#shared/repository/repo-types'
import type { LocalGitExecOptions } from '../repositories/github-repository-identity'
import {
  resolveGitHubRepoExecution,
  resolveIssueGitHubApiRepositorySource
} from '../repositories/github-api-repository'
import type { GitHubRepositoryIdentity as GitHubApiRepository } from '#shared/github/repositories/repository-identity'
import { acquire, release } from '../execution/github-operation-slots'
import { classifyGhError, classifyPullRequestUpdateError } from '../api/gh-error-classification'
import { ghExecFileAsync } from '../../git/command-runner/hosted-cli/gh-exec-file'
import { extractExecError } from '../../git/command-runner/process-capture/exec-error'
import {
  classifiedFailure,
  codeHostFailure,
  combinedClassifiedFailure
} from '#shared/source-control/code-host-failure-copy'
import type { ClassifiedError } from '#shared/errors/classified-error'
import { errorMessage } from '#shared/errors/error-message'
import { DESCRIPTION_NOT_SAVED, mergeDescriptionEdit } from '../work-items/description-merge'
import { githubBodyImageUrls, githubBodyMediaHeaders } from '../attachments/body-image-urls'
import { invalidateGitHubTaskCacheForRepo } from '../work-item-cache/github-task-cache-service'

const ISSUE_IDS_QUERY = `query($owner: String!, $name: String!, $number: Int!, $duplicateOf: Int!, $withDuplicate: Boolean!) {
  repository(owner: $owner, name: $name) {
    issue(number: $number) { id }
    duplicate: issue(number: $duplicateOf) @include(if: $withDuplicate) { id }
  }
}`

const CLOSE_ISSUE_MUTATION = `mutation($issueId: ID!, $stateReason: IssueClosedStateReason!, $duplicateIssueId: ID) {
  closeIssue(input: { issueId: $issueId, stateReason: $stateReason, duplicateIssueId: $duplicateIssueId }) {
    issue { id }
  }
}`

/** gh before 2.16 has no --reason and before 2.88 no --duplicate-of; `setClosedIssueReason` runs the mutation they would. */
function isMissingCloseReasonFlag(error: unknown): boolean {
  return /unknown flag:\s*--(?:reason|duplicate-of)(?!\S)/.test(extractExecError(error).stderr)
}

// The same closeIssue mutation gh runs for an open issue; on a closed one it updates the reason in place.
async function setClosedIssueReason(
  ownerRepo: GitHubApiRepository,
  issueNumber: number,
  reason: GitHubIssueCloseReason,
  duplicateOf: number | undefined,
  ghOptions: Parameters<typeof ghExecFileAsync>[1]
): Promise<void> {
  const withDuplicate = reason === 'duplicate' && duplicateOf !== undefined
  const { stdout } = await ghExecFileAsync(
    [
      'api',
      'graphql',
      '-f',
      `query=${ISSUE_IDS_QUERY}`,
      '-f',
      `owner=${ownerRepo.owner}`,
      '-f',
      `name=${ownerRepo.repo}`,
      '-F',
      `number=${issueNumber}`,
      '-F',
      `duplicateOf=${withDuplicate ? duplicateOf : issueNumber}`,
      '-F',
      `withDuplicate=${withDuplicate}`
    ],
    ghOptions
  )
  const repository = JSON.parse(stdout)?.data?.repository
  const issueId: unknown = repository?.issue?.id
  const duplicateId: unknown = repository?.duplicate?.id
  if (typeof issueId !== 'string' || (withDuplicate && typeof duplicateId !== 'string')) {
    throw new Error(`Could not resolve issue #${issueNumber} to change its close reason`)
  }
  await ghExecFileAsync(
    [
      'api',
      'graphql',
      '-f',
      `query=${CLOSE_ISSUE_MUTATION}`,
      '-f',
      `issueId=${issueId}`,
      '-f',
      `stateReason=${reason.toUpperCase()}`,
      ...(typeof duplicateId === 'string' ? ['-f', `duplicateIssueId=${duplicateId}`] : [])
    ],
    ghOptions
  )
}

export async function closeGitHubIssue(
  ownerRepo: GitHubApiRepository,
  issueNumber: number,
  stateReason: GitHubIssueCloseReason | undefined,
  duplicateOf: number | undefined,
  ghOptions: Parameters<typeof ghExecFileAsync>[1]
): Promise<void> {
  const closeArgs = [
    'issue',
    'close',
    String(issueNumber),
    '--repo',
    `${ownerRepo.owner}/${ownerRepo.repo}`
  ]
  // A duplicate with no target closes without a reason, as before.
  const reason = stateReason === 'duplicate' && !duplicateOf ? undefined : stateReason
  if (reason === 'completed') {
    closeArgs.push('--reason', 'completed')
  } else if (reason === 'not_planned') {
    closeArgs.push('--reason', 'not planned')
  } else if (reason === 'duplicate') {
    closeArgs.push('--duplicate-of', String(duplicateOf))
  }
  const wrote = await ghExecFileAsync(closeArgs, ghOptions).then(
    ({ stderr }) => !/\) is already closed\s*$/m.test(stderr),
    (err: unknown) => {
      if (reason && isMissingCloseReasonFlag(err)) {
        return false
      }
      throw err
    }
  )
  // Why: gh exits 0 without writing when the issue is already closed, so a new reason needs its own write.
  if (reason && !wrote) {
    await setClosedIssueReason(ownerRepo, issueNumber, reason, duplicateOf, ghOptions)
  }
}

// Why: gh reads --add-label/--remove-label as CSV, so a comma or quote would split one label in two.
function ghLabelFlagValue(label: string): string {
  return /[",\r\n]/.test(label) ? `"${label.replaceAll('"', '""')}"` : label
}

/** The body to write for an edit, with what others wrote since it started. */
export async function resolveDescriptionBody(
  ownerRepo: GitHubApiRepository,
  resource: `issues/${number}` | `pulls/${number}`,
  { body, baseBody, unconfirmedBodies }: { body?: string } & GitHubDescriptionEdit,
  ghOptions: Parameters<typeof ghExecFileAsync>[1]
): Promise<
  { ok: true; body: string | undefined } | Extract<GitHubIssueUpdateResult, { ok: false }>
> {
  if (body === undefined || baseBody === undefined) {
    return { ok: true, body }
  }
  await acquire()
  try {
    const { stdout } = await ghExecFileAsync(
      ['api', `repos/${ownerRepo.owner}/${ownerRepo.repo}/${resource}`],
      ghOptions
    )
    const item: { body?: string | null } = JSON.parse(stdout)
    const edit = { body, baseBody, unconfirmedBodies }
    const merged = await mergeDescriptionEdit(edit, item.body ?? '')
    return merged === null
      ? { ok: false, error: DESCRIPTION_NOT_SAVED, bodyNotSent: true }
      : { ok: true, body: merged }
  } catch (err) {
    const classify = resource.startsWith('pulls/')
      ? classifyPullRequestUpdateError
      : classifyGhError
    return { ...classifiedFailure(classify(errorMessage(err))), bodyNotSent: true }
  } finally {
    release()
  }
}

export async function updateIssue(
  repoPath: string,
  issueNumber: number,
  updates: GitHubIssueUpdate,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {},
  preference?: IssueSourcePreference,
  ownerRepoOverride?: GitHubApiRepository | null
): Promise<GitHubIssueUpdateResult> {
  const { duplicateOf } = updates
  if (duplicateOf !== undefined && (!Number.isSafeInteger(duplicateOf) || duplicateOf < 1)) {
    return codeHostFailure('invalidUpdate', 'duplicateOf must be a positive integer.')
  }
  const { ownerRepo, ghOptions } = await resolveGitHubRepoExecution(
    repoPath,
    ownerRepoOverride ??
      (async () =>
        (
          await resolveIssueGitHubApiRepositorySource(
            repoPath,
            preference,
            connectionId,
            localGitOptions
          )
        ).source),
    connectionId,
    localGitOptions
  )
  if (!ownerRepo) {
    return codeHostFailure('github.repoUnresolved')
  }

  const repo = `${ownerRepo.owner}/${ownerRepo.repo}`
  const errors: ClassifiedError[] = []
  let bodyImageUrls: Record<string, string> | undefined
  let attemptedMutation = false

  const description = await resolveDescriptionBody(
    ownerRepo,
    `issues/${issueNumber}`,
    updates,
    ghOptions
  )
  if (!description.ok) {
    return description
  }
  const { body } = description

  if (updates.state) {
    attemptedMutation = true
    await acquire()
    try {
      await (updates.state === 'closed'
        ? closeGitHubIssue(ownerRepo, issueNumber, updates.stateReason, duplicateOf, ghOptions)
        : ghExecFileAsync(['issue', 'reopen', String(issueNumber), '--repo', repo], ghOptions))
    } catch (err) {
      // Why: gh exits 0 when the issue is already in the target state, so any failure is real.
      const stderr = errorMessage(err)
      errors.push(classifyGhError(stderr))
    } finally {
      release()
    }
  }

  if (body !== undefined) {
    attemptedMutation = true
    await acquire()
    try {
      const { stdout } = await ghExecFileAsync(
        [
          'api',
          '-X',
          'PATCH',
          `repos/${ownerRepo.owner}/${ownerRepo.repo}/issues/${issueNumber}`,
          ...githubBodyMediaHeaders(body),
          '--input',
          '-'
        ],
        { ...ghOptions, stdin: JSON.stringify({ body }) }
      )
      try {
        const response: { body?: string; body_html?: string } = JSON.parse(stdout)
        if (response?.body === body) {
          bodyImageUrls = await githubBodyImageUrls(response.body, response.body_html)
        }
      } catch {
        // Optional display data cannot turn an accepted edit into a failed write.
      }
    } catch (err) {
      const stderr = errorMessage(err)
      errors.push(classifyGhError(stderr))
    } finally {
      release()
    }
  }

  const editArgs: string[] = ['issue', 'edit', String(issueNumber), '--repo', repo]
  let hasEditArgs = false

  if (updates.title) {
    editArgs.push('--title', updates.title)
    hasEditArgs = true
  }
  for (const label of updates.addLabels ?? []) {
    editArgs.push('--add-label', ghLabelFlagValue(label))
    hasEditArgs = true
  }
  for (const label of updates.removeLabels ?? []) {
    editArgs.push('--remove-label', ghLabelFlagValue(label))
    hasEditArgs = true
  }
  for (const assignee of updates.addAssignees ?? []) {
    editArgs.push('--add-assignee', assignee)
    hasEditArgs = true
  }
  for (const assignee of updates.removeAssignees ?? []) {
    editArgs.push('--remove-assignee', assignee)
    hasEditArgs = true
  }

  if (hasEditArgs) {
    attemptedMutation = true
    await acquire()
    try {
      await ghExecFileAsync(editArgs, ghOptions)
    } catch (err) {
      const stderr = errorMessage(err)
      errors.push(classifyGhError(stderr))
    } finally {
      release()
    }
  }

  // Invalidate whenever any remote write was attempted so partial failures cannot leave stale cached state.
  if (attemptedMutation) {
    await invalidateGitHubTaskCacheForRepo({
      ownerRepo,
      connectionId,
      wslDistro: ghOptions.wslDistro ?? localGitOptions.wslDistro,
      ghAccount: ghOptions.ghAccount ?? localGitOptions.ghAccount,
      host: ghOptions.host,
      env: ghOptions.env
    })
  }
  if (errors.length > 0) {
    return combinedClassifiedFailure(errors)
  }
  return { ok: true, bodyImageUrls, ...(body === updates.body ? {} : { body }) }
}
