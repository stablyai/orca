import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { hostedReviewSshConnectionId } from '../../../source-control/hosted-review-execution-host'
import type {
  CreateHostedReviewInput,
  CreateHostedReviewResult
} from '../../../../shared/source-control/hosted-review/hosted-review-contracts'
import {
  normalizeHostedReviewBaseRef,
  normalizeHostedReviewHeadRef
} from '../../../../shared/source-control/hosted-review/hosted-review-refs'
import { ghExecFileAsync } from '../../../git/command-runner/hosted-cli/gh-exec-file'
import { acquire, release } from '../../execution/github-operation-slots'
import {
  ghRepoExecOptions,
  githubRepoContext,
  withGitHubRepoExecution
} from '../../repositories/github-repository-identity'
import {
  getHostedReviewLocalGitOptions,
  type HostedReviewExecutionOptions
} from '../../../source-control/hosted-review-git-options'
import { getOriginGitHubApiRepository } from '../../repositories/github-api-repository-remote-probe'
import { githubHostExecOptions } from '../../repositories/github-repository-host'
import { readHostedReviewTemplate } from '../../../source-control/pull-request-template'
import { classifyCreatePRError, parseCreatePRPayload } from './create-pr-error-classification'
import { resolvePullRequestTarget } from './fork-pull-request-target'
import { findOpenPRByHeadBase } from './pull-request-template'

export async function createGitHubPullRequest(
  repoPath: string,
  input: CreateHostedReviewInput,
  executionHostId: ExecutionHostId,
  options: HostedReviewExecutionOptions = {}
): Promise<CreateHostedReviewResult> {
  if (input.provider !== 'github') {
    return {
      ok: false,
      code: 'unsupported_provider',
      error: 'Creating reviews for this provider is not supported yet.',
      reason: 'provider_not_supported'
    }
  }

  // `gh` runs on this client whatever the host; only the git reads under it are routed.
  const connectionId = hostedReviewSshConnectionId(executionHostId)

  return withGitHubRepoExecution(
    repoPath,
    connectionId,
    getHostedReviewLocalGitOptions(options),
    async () => {
      // The unqualified head branch belongs to origin; retain its resolved host.
      const ownerRepo = await getOriginGitHubApiRepository(
        repoPath,
        connectionId,
        getHostedReviewLocalGitOptions(options)
      )
      if (!ownerRepo) {
        return {
          ok: false,
          code: 'unsupported_provider',
          error: 'Creating pull requests requires a GitHub remote.',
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
          error: 'Create PR failed: base branch and title are required.',
          reason: 'base_and_title_required'
        }
      }
      const ownRepo = `${ownerRepo.owner}/${ownerRepo.repo}`
      if (head && head === base && (input.targetRepo || ownRepo) === ownRepo) {
        return {
          ok: false,
          code: 'validation',
          error: 'Create PR failed: choose a different base branch before creating a pull request.',
          reason: 'same_base_branch'
        }
      }

      const localGitOptions = getHostedReviewLocalGitOptions(options)
      const context = githubRepoContext(repoPath, connectionId, localGitOptions)
      const ghOptions = { ...ghRepoExecOptions(context), ...githubHostExecOptions(ownerRepo) }
      // Before acquire: the parent lookup takes its own gh slot.
      const target = await resolvePullRequestTarget(ownerRepo, input.targetRepo, ghOptions)
      if (!target || (target !== ownerRepo && !head)) {
        return {
          ok: false,
          code: 'validation',
          error:
            'Create PR failed: Orca could not confirm the target repository, so nothing was created. Refresh source control and try again.',
          reason: 'target_unconfirmed'
        }
      }
      // The runner qualifies --repo using options.host.
      const repoArg = `${target.owner}/${target.repo}`
      const headRef = `${ownerRepo.owner}:${head}`

      await acquire()
      try {
        const body =
          input.useTemplate && !input.body?.trim()
            ? await readHostedReviewTemplate(repoPath, connectionId, 'github')
            : (input.body ?? '')
        const createArgs = [
          'pr',
          'create',
          '--repo',
          repoArg,
          '--base',
          base,
          '--title',
          title,
          '--body-file',
          '-'
        ]
        if (head) {
          createArgs.push('--head', head)
        }
        if (input.draft) {
          createArgs.push('--draft')
        }
        // `gh pr create` cannot select a fork that an organization owns; REST names its repository.
        const parentRequest = target !== ownerRepo && {
          title,
          body,
          base,
          head: headRef,
          draft: Boolean(input.draft),
          head_repo: `${ownerRepo.owner}/${ownerRepo.repo}`,
          maintainer_can_modify: true
        }
        const restArgs = ['api', '-XPOST', `repos/${repoArg}/pulls`, '--input=-', '--jq=.html_url']
        try {
          const { stdout } = await ghExecFileAsync(parentRequest ? restArgs : createArgs, {
            ...ghOptions,
            stdin: parentRequest ? JSON.stringify(parentRequest) : body,
            timeout: 60_000,
            idempotent: false
          })
          const created = parseCreatePRPayload(stdout)
          if (created) {
            return { ok: true, ...created }
          }
          const found = head
            ? await findOpenPRByHeadBase({
                repoPath,
                repo: target,
                head: parentRequest ? headRef : head,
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
            error: 'PR creation may have completed. Refreshing branch review state...',
            reason: 'creation_unconfirmed'
          }
        } catch (error) {
          const classified = classifyCreatePRError(error, `${repoArg}:${base}`)
          if (
            !classified.ok &&
            (classified.code === 'already_exists' || classified.code === 'unknown_completion') &&
            head
          ) {
            const existing = await findOpenPRByHeadBase({
              repoPath,
              repo: target,
              head: parentRequest ? headRef : head,
              base,
              connectionId,
              options
            }).catch(() => null)
            if (existing) {
              return {
                ok: false,
                code: 'already_exists',
                error: 'A pull request already exists for this branch.',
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
  )
}
