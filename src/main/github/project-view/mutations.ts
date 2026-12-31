import { githubBodyImageUrls, githubBodyMediaHeaders } from '../attachments/body-image-urls'
import { acquire, release } from '../execution/github-operation-slots'
import { assertPositiveInt, validateSlugArgs } from './project-argument-validation'
import { extractExecError } from '../../git/command-runner/process-capture/exec-error'
import { ghExecFileAsync } from '../../git/command-runner/hosted-cli/gh-exec-file'
import { closeGitHubIssue } from '../issues/issue-update'
import { noteRepositoryRateLimitSpend, repositoryRateLimitGuard } from '../api/rate-limit'
import { projectGhExecOptions, projectHostAuthenticationError } from './project-host-execution'
import { runRest } from './project-rest'
import { classifyProjectError, rateLimitedError } from './project-error-classification'
import type { GitHubProjectMutationResult } from '#shared/github/projects/project-result-types'
import { resolveDescriptionUpdate } from './description-update'
import type { UpdateIssueBySlugArgs } from '#shared/github/projects/project-request-types'

export async function updateIssueBySlug(
  args: UpdateIssueBySlugArgs
): Promise<GitHubProjectMutationResult> {
  const validation = validateSlugArgs(args.owner, args.repo)
  if (!validation.ok) {
    return validation
  }
  const number = assertPositiveInt(args.number, 'number')
  if (!number.ok) {
    return { ok: false, error: number.error }
  }
  if (!args.updates || typeof args.updates !== 'object') {
    return {
      ok: false,
      error: { type: 'validation_error', message: 'Updates required.', reason: 'updates_required' }
    }
  }
  const duplicateError = validateDuplicateUpdate(args)
  if (duplicateError) {
    return duplicateError
  }
  const authError = await projectHostAuthenticationError(args.host)
  if (authError) {
    return { ok: false, error: authError, bodyNotSent: true }
  }
  const base = `repos/${args.owner}/${args.repo}/issues/${args.number}`
  // Before any write, so a failed read leaves the issue as it was.
  const description = await resolveDescriptionUpdate(base, args.host, args.updates)
  if (!description.ok) {
    return description
  }
  const stateResult = await updateIssueState(args)
  if (!stateResult.ok) {
    return stateResult
  }
  const { title } = args.updates
  const { body } = description
  let bodyImageUrls: Record<string, string> | undefined
  if (title !== undefined || body !== undefined) {
    const payload: { title?: string; body?: string } = {}
    const patchArgs = ['-X', 'PATCH', base]
    if (title !== undefined) {
      payload.title = title
    }
    if (body !== undefined) {
      patchArgs.push(...githubBodyMediaHeaders(body))
      payload.body = body
    }
    patchArgs.push('-H', 'Content-Type: application/json; charset=utf-8', '--input', '-')
    const result = await runRest<{ body?: string; body_html?: string }>(
      patchArgs,
      undefined,
      'core',
      {
        ...projectGhExecOptions(args.host),
        stdin: JSON.stringify(payload)
      }
    )
    if (!result.ok) {
      return { ok: false, error: result.error }
    }
    try {
      if (body !== undefined && result.data?.body === body) {
        bodyImageUrls = await githubBodyImageUrls(body, result.data.body_html)
      }
    } catch {
      // Optional display data cannot turn an accepted edit into a failed write.
    }
  }
  const labelResult = await updateIssueLabels(args, base)
  if (!labelResult.ok) {
    return labelResult
  }
  const assigneeResult = await updateIssueAssignees(args, base)
  return assigneeResult.ok
    ? { ok: true, bodyImageUrls, ...(body === args.updates.body ? {} : { body }) }
    : assigneeResult
}

function validateDuplicateUpdate(args: UpdateIssueBySlugArgs): GitHubProjectMutationResult | null {
  const { duplicateOf, state, stateReason } = args.updates
  if (duplicateOf !== undefined && (state !== 'closed' || stateReason !== 'duplicate')) {
    return {
      ok: false,
      error: {
        type: 'validation_error',
        message: 'Duplicate target is only valid when closing as duplicate.',
        reason: 'duplicate_target_not_allowed'
      }
    }
  }
  if (state === 'closed' && stateReason === 'duplicate' && duplicateOf === undefined) {
    return {
      ok: false,
      error: {
        type: 'validation_error',
        message: 'Duplicate target issue number is required.',
        reason: 'duplicate_target_required'
      }
    }
  }
  if (duplicateOf !== undefined) {
    const duplicate = assertPositiveInt(duplicateOf, 'duplicateOf')
    if (!duplicate.ok) {
      return { ok: false, error: duplicate.error }
    }
  }
  return null
}

async function updateIssueState(args: UpdateIssueBySlugArgs): Promise<GitHubProjectMutationResult> {
  const { state, stateReason, duplicateOf } = args.updates
  if (state === undefined) {
    return { ok: true }
  }
  const guard = repositoryRateLimitGuard(args, 'graphql')
  if (guard.blocked) {
    return { ok: false, error: rateLimitedError(guard) }
  }
  const ghOptions: Parameters<typeof ghExecFileAsync>[1] = {
    encoding: 'utf-8',
    ...projectGhExecOptions(args.host)
  }
  await acquire()
  noteRepositoryRateLimitSpend(args, 'graphql')
  try {
    await (state === 'closed'
      ? closeGitHubIssue(args, args.number, stateReason, duplicateOf, ghOptions)
      : ghExecFileAsync(
          ['issue', 'reopen', String(args.number), '--repo', `${args.owner}/${args.repo}`],
          ghOptions
        ))
    return { ok: true }
  } catch (error) {
    const { stderr, stdout } = extractExecError(error)
    return { ok: false, error: classifyProjectError(stderr, stdout, args.host) }
  } finally {
    release()
  }
}

async function updateIssueLabels(
  args: UpdateIssueBySlugArgs,
  base: string
): Promise<GitHubProjectMutationResult> {
  const { addLabels = [], removeLabels = [] } = args.updates
  const options = projectGhExecOptions(args.host)
  if (removeLabels.length > 1) {
    let fetched = await runRest<({ name?: string } | { name?: string }[])[]>(
      ['--paginate', '--slurp', '-X', 'GET', `${base}/labels`],
      undefined,
      'core',
      options
    )
    if (
      !fetched.ok &&
      /unknown flag:\s*--slurp/i.test(`${fetched.error.detail ?? ''} ${fetched.error.message}`)
    ) {
      // gh < 2.48 lacks --slurp; fall back to a single 100-label page.
      fetched = await runRest<({ name?: string } | { name?: string }[])[]>(
        ['-X', 'GET', `${base}/labels?per_page=100`],
        undefined,
        'core',
        options
      )
    }
    if (!fetched.ok) {
      return { ok: false, error: fetched.error }
    }
    const names = new Set(
      fetched.data
        .flat()
        .map((label) => label.name)
        .filter((name): name is string => Boolean(name))
    )
    for (const label of removeLabels) {
      names.delete(label)
    }
    for (const label of addLabels) {
      names.add(label)
    }
    if (names.size === 0) {
      const result = await runRest<unknown>(['-X', 'DELETE', `${base}/labels`], undefined, 'core', {
        expectEmpty: true,
        ...options
      })
      return result.ok || result.error.type === 'not_found'
        ? { ok: true }
        : { ok: false, error: result.error }
    }
    const putArgs = ['-X', 'PUT', `${base}/labels`]
    for (const name of names) {
      putArgs.push('--raw-field', `labels[]=${name}`)
    }
    const result = await runRest<unknown>(putArgs, undefined, 'core', options)
    return result.ok ? { ok: true } : { ok: false, error: result.error }
  }
  if (addLabels.length > 0) {
    const postArgs = ['-X', 'POST', `${base}/labels`]
    for (const label of addLabels) {
      postArgs.push('--raw-field', `labels[]=${label}`)
    }
    const result = await runRest<unknown>(postArgs, undefined, 'core', options)
    if (!result.ok) {
      return { ok: false, error: result.error }
    }
  }
  if (removeLabels.length === 1) {
    const result = await runRest<unknown>(
      ['-X', 'DELETE', `${base}/labels/${encodeURIComponent(removeLabels[0])}`],
      undefined,
      'core',
      { expectEmpty: true, ...options }
    )
    if (!result.ok && result.error.type !== 'not_found') {
      return { ok: false, error: result.error }
    }
  }
  return { ok: true }
}

type AssigneesReply = { assignees?: unknown } | null

/** GitHub ignores an assignee edit the user may not make, yet reports success; an unreadable reply proves nothing. */
function assigneesNotChanged(reply: AssigneesReply, logins: string[], assigned: boolean): boolean {
  const users = reply?.assignees
  if (!Array.isArray(users) || users.some((user) => typeof user?.login !== 'string')) {
    return false
  }
  const current = new Set(users.map((user) => user.login.toLowerCase()))
  return logins.some((login) => current.has(login.toLowerCase()) !== assigned)
}

const ASSIGNEES_NOT_CHANGED: GitHubProjectMutationResult = {
  ok: false,
  error: {
    type: 'unknown',
    message:
      "GitHub didn't apply this assignee change. You may not have permission, or this person can't be assigned here.",
    reason: 'assignees_not_changed'
  }
}

async function updateIssueAssignees(
  args: UpdateIssueBySlugArgs,
  base: string
): Promise<GitHubProjectMutationResult> {
  const { addAssignees = [], removeAssignees = [] } = args.updates
  const options = projectGhExecOptions(args.host)
  if (addAssignees.length > 0) {
    const postArgs = ['-X', 'POST', `${base}/assignees`]
    for (const login of addAssignees) {
      postArgs.push('--raw-field', `assignees[]=${login}`)
    }
    const result = await runRest<AssigneesReply>(postArgs, undefined, 'core', options)
    if (!result.ok) {
      return { ok: false, error: result.error }
    }
    if (assigneesNotChanged(result.data, addAssignees, true)) {
      return ASSIGNEES_NOT_CHANGED
    }
  }
  if (removeAssignees.length > 0) {
    const deleteArgs = ['-X', 'DELETE', `${base}/assignees`]
    for (const login of removeAssignees) {
      deleteArgs.push('--raw-field', `assignees[]=${login}`)
    }
    const result = await runRest<AssigneesReply>(deleteArgs, undefined, 'core', options)
    if (!result.ok) {
      return { ok: false, error: result.error }
    }
    if (assigneesNotChanged(result.data, removeAssignees, false)) {
      return ASSIGNEES_NOT_CHANGED
    }
  }
  return { ok: true }
}
