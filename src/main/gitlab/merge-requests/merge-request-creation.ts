import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import { hostedReviewCreateErrorText } from '../../source-control/hosted-review-create-error-text'
import { hostedReviewSshConnectionId } from '../../source-control/hosted-review-execution-host'
import {
  glabServerReason,
  withServerReason
} from '../../source-control/hosted-review-server-reason'
import { readHostedReviewTemplate } from '../../source-control/pull-request-template'
import type {
  CreateHostedReviewInput,
  CreateHostedReviewResult
} from '../../../shared/source-control/hosted-review/hosted-review-contracts'
import {
  normalizeHostedReviewBaseRef,
  normalizeHostedReviewHeadRef
} from '../../../shared/source-control/hosted-review/hosted-review-refs'
import {
  getHostedReviewLocalGitOptions,
  hasHostedReviewLocalGitOptions,
  type HostedReviewExecutionOptions
} from '../../source-control/hosted-review-git-options'
import { getProjectSlug } from '../projects/gitlab-project-slug'
import { acquire, release } from '../requests/glab-request-admission'
import { glabExecFileAsync } from '../../git/command-runner/hosted-cli/glab-exec-file'
import { glabRunKey } from '../projects/gitlab-known-host-probe'
import { glabHostEnvOptions, glabRepoExecOptions } from '../projects/gitlab-project-ref-resolution'
import { glabRepoFlag } from '../projects/ssh-aliased-glab-hosts'
import { findOpenMRByHeadBase, parseMergeRequestPayload } from './merge-request-creation-lookup'

function execErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    const maybeExec = error as Error & { stderr?: unknown; stdout?: unknown }
    return [maybeExec.stderr, maybeExec.stdout, error.message]
      .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
      .join('\n')
      .trim()
  }
  return String(error)
}

export function classifyCreateMRError(error: unknown): CreateHostedReviewResult {
  return withServerReason(classifyCreateMRFailure(error), 'MR', glabServerReason(error))
}

function classifyCreateMRFailure(error: unknown): CreateHostedReviewResult {
  const message = execErrorMessage(error)
  if (message) {
    console.warn('createGitLabMergeRequest failed:', message)
  }
  const lower = hostedReviewCreateErrorText(message)
  if (
    lower.includes('not logged') ||
    lower.includes('not authenticated') ||
    lower.includes('authentication') ||
    lower.includes('glab auth login') ||
    lower.includes('http 401')
  ) {
    return {
      ok: false,
      code: 'auth_required',
      error:
        'Create MR failed: GitLab is not authenticated. Next step: run glab auth login in this environment.',
      reason: 'auth_required'
    }
  }
  if (lower.includes('already exists') || lower.includes('merge request already exists')) {
    return {
      ok: false,
      code: 'already_exists',
      error: 'A merge request already exists for this branch.',
      reason: 'existing_review'
    }
  }
  if (lower.includes('timed out') || lower.includes('timeout')) {
    return {
      ok: false,
      code: 'unknown_completion',
      error: 'MR creation may have completed. Refreshing branch review state...',
      reason: 'creation_unconfirmed'
    }
  }
  if (lower.includes('validation failed') || lower.includes('http 422')) {
    return {
      ok: false,
      code: 'validation',
      error:
        'Create MR failed: GitLab rejected the merge request. Check the base branch and branch state, then try again.',
      reason: 'rejected'
    }
  }
  return {
    ok: false,
    code: 'unknown',
    error: 'Create MR failed: GitLab could not create the merge request. Try again in a moment.',
    reason: 'create_failed'
  }
}

function hostedReviewExecutionOptionArgs(
  options: HostedReviewExecutionOptions
): [] | [HostedReviewExecutionOptions] {
  return hasHostedReviewLocalGitOptions(options) ? [options] : []
}

export async function createGitLabMergeRequest(
  repoPath: string,
  input: CreateHostedReviewInput,
  executionHostId: ExecutionHostId,
  options: HostedReviewExecutionOptions = {}
): Promise<CreateHostedReviewResult> {
  if (input.provider !== 'gitlab') {
    return {
      ok: false,
      code: 'unsupported_provider',
      error: 'Creating reviews for this provider is not supported yet.',
      reason: 'provider_not_supported'
    }
  }

  // `glab` runs on this client whatever the host; only the git reads under it are routed.
  const connectionId = hostedReviewSshConnectionId(executionHostId)

  const projectRef = await getProjectSlug(
    repoPath,
    connectionId,
    ...hostedReviewExecutionOptionArgs(options)
  )
  if (!projectRef) {
    return {
      ok: false,
      code: 'unsupported_provider',
      error: 'Creating merge requests requires a GitLab remote.',
      reason: 'unsupported_provider'
    }
  }

  const base = normalizeHostedReviewBaseRef(input.base)
  const head = input.head ? normalizeHostedReviewHeadRef(input.head) || undefined : undefined
  const title = input.title.trim()
  if (!base || !title) {
    return {
      ok: false,
      code: 'validation',
      error: 'Create MR failed: base branch and title are required.',
      reason: 'base_and_title_required'
    }
  }
  if (head && head === base) {
    return {
      ok: false,
      code: 'validation',
      error: 'Create MR failed: choose a different base branch before creating a merge request.',
      reason: 'same_base_branch'
    }
  }

  await acquire()
  try {
    const body =
      input.useTemplate && !input.body?.trim()
        ? await readHostedReviewTemplate(repoPath, connectionId, 'gitlab')
        : (input.body ?? '')
    const createArgs = [
      'mr',
      'create',
      '-R',
      glabRepoFlag(
        projectRef,
        glabRunKey(repoPath, connectionId, getHostedReviewLocalGitOptions(options))
      ),
      '--target-branch',
      base,
      '--title',
      title,
      '--description',
      body,
      '--yes'
    ]
    if (head) {
      createArgs.push('--source-branch', head)
    }
    if (input.draft) {
      createArgs.push('--draft')
    }
    try {
      const { stdout } = await glabExecFileAsync(createArgs, {
        ...glabRepoExecOptions(repoPath, connectionId),
        ...(connectionId ? {} : getHostedReviewLocalGitOptions(options)),
        ...glabHostEnvOptions(projectRef),
        timeout: 60_000,
        idempotent: false
      })
      const created = parseMergeRequestPayload(stdout)
      if (created) {
        return { ok: true, ...created }
      }
      const found = head
        ? await findOpenMRByHeadBase({
            repoPath,
            projectRef,
            head,
            base,
            connectionId,
            options
          }).catch(() => null)
        : null
      if (found) {
        return { ok: true, ...found }
      }
      return {
        ok: false,
        code: 'unknown_completion',
        error: 'MR creation may have completed. Refreshing branch review state...',
        reason: 'creation_unconfirmed'
      }
    } catch (error) {
      const classified = classifyCreateMRError(error)
      if (
        !classified.ok &&
        (classified.code === 'already_exists' || classified.code === 'unknown_completion') &&
        head
      ) {
        const existing = await findOpenMRByHeadBase({
          repoPath,
          projectRef,
          head,
          base,
          connectionId,
          options
        }).catch(() => null)
        if (existing) {
          return {
            ok: false,
            code: 'already_exists',
            error: 'A merge request already exists for this branch.',
            reason: 'existing_review',
            existingReview: existing
          }
        }
      }
      return classified
    }
  } finally {
    release()
  }
}
