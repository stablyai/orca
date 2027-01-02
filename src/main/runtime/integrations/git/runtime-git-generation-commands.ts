import {
  textGenerationFailure,
  textGenerationFailureCodeFields
} from '../../../../shared/text-generation/text-generation-failure-copy'
import type { CommitMessageDraftContext } from '../../../../shared/source-control/ai/generation/commit-message-generation'
import { getCommitMessageModelDiscoveryHostKey } from '../../../../shared/source-control/ai/generation/commit-message-host-key'
import type { HostedReviewProvider } from '../../../../shared/source-control/hosted-review/hosted-review-contracts'
import { withLinkedIssueDraftContext } from '../../../../shared/source-control/ai/recipes/source-control-ai-action-variables'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import { errorMessage } from '../../../../shared/errors/error-message'
import { getStagedCommitContext } from '../../../git/source-control/mutations/staged-commit-context'
import { sshHostNotServedMessage } from '../../../providers/ssh-host-not-served-error'
import {
  loadPullRequestLinkedIssue,
  resolvePullRequestTemplateLinkedIssue,
  resolveSourceControlAiSameRepoLinkedIssue
} from '../../../source-control/pull-request-linked-issue'
import { resolveHostedReviewBodyForGeneration } from '../../../source-control/pull-request-template'
import { prepareLocalCommitMessageAgentEnv } from '../../../text-generation/execution/commit-message-agent-environment'
import { assertWslDistroRunningForExec } from '../../../wsl/discovery/wsl-background-exec-gate'
import { discoverClaudeModelsFromHostCatalog } from './runtime-git-claude-host-catalog'
import {
  cancelGenerateCommitMessageLocal,
  cancelGeneratePullRequestFieldsLocal,
  discoverCommitMessageModelsLocal,
  generateCommitMessageFromContext,
  generatePullRequestFieldsFromContext,
  resolveCommitMessageSettings
} from '../../../text-generation/commit-message-text-generation'
import type {
  DiscoverCommitMessageModelsResult,
  GenerateCommitMessageResult
} from '../../../text-generation/source-control-text-generation-types'
import type { GeneratePullRequestFieldsResult } from '../../../text-generation/commit-message-text-generation'
import { getPullRequestDraftContext } from '../../../text-generation/pull-request-context/pull-request-context'
import {
  CANCELED_GENERATION_RESULT,
  runCancelableLocalGeneration
} from '../../../text-generation/execution/source-control-generation-lanes'
import {
  localGitOptionsForTarget,
  runtimeGitRouteForTarget,
  type RuntimeGitCommandHost
} from './runtime-git-command-target'
import {
  getRuntimeGitGenerationSettings,
  linkedIssueMetaForTarget,
  localAgentRuntimeTargetForTarget,
  localTextGenerationTargetForTarget,
  localWslDistroForModelDiscovery,
  pullRequestDraftGitExec,
  type RuntimeCommitMessageSettingsOverride
} from './runtime-git-generation-context'

export class RuntimeGitGenerationCommands {
  constructor(private readonly host: RuntimeGitCommandHost) {}

  async generateRuntimeCommitMessage(
    worktreeSelector: string,
    settingsOverride?: RuntimeCommitMessageSettingsOverride
  ): Promise<GenerateCommitMessageResult> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    const route = runtimeGitRouteForTarget(target)
    const discoveryHostKey =
      settingsOverride?.commitMessageDiscoveryHostKey ??
      getCommitMessageModelDiscoveryHostKey(route.kind === 'ssh' ? route.connectionId : null)
    const resolvedSettings = settingsOverride?.sourceControlAiResolvedParams
      ? {
          ok: true as const,
          params: settingsOverride.sourceControlAiResolvedParams
        }
      : resolveCommitMessageSettings(
          getRuntimeGitGenerationSettings(
            this.host.getRuntimeSettings(),
            settingsOverride,
            'commitMessage'
          ),
          discoveryHostKey,
          'commitMessage',
          target.repo ?? null
        )
    if (!resolvedSettings.ok) {
      return {
        success: false,
        error: resolvedSettings.error,
        ...textGenerationFailureCodeFields(resolvedSettings)
      }
    }

    if (route.kind === 'ssh') {
      return { success: false, error: sshHostNotServedMessage(route.connectionId) }
    }

    return runCancelableLocalGeneration<GenerateCommitMessageResult>(
      'commit-message',
      target.worktree.path,
      async (isCanceled) => {
        let context: CommitMessageDraftContext | null
        try {
          context = await getStagedCommitContext(target.worktree.path, {
            ...localGitOptionsForTarget(target),
            admissionTier: 'interactive'
          })
        } catch (error) {
          console.error('[runtime-git] Failed to read staged commit context:', error)
          return {
            success: false,
            ...textGenerationFailure('stagedChangesReadFailed')
          }
        }
        if (!context) {
          return { success: false, ...textGenerationFailure('noStagedChanges') }
        }
        const issueMeta = linkedIssueMetaForTarget(this.host, target)
        const sameRepoLinkedIssue = await resolveSourceControlAiSameRepoLinkedIssue({
          meta: issueMeta,
          repoPath: target.worktree.path,
          repoId: target.repo?.id ?? target.worktree.repoId,
          repo: target.repo ?? null,
          localGitOptions: { ...localGitOptionsForTarget(target), admissionTier: 'interactive' },
          commandInputTemplate: resolvedSettings.params.commandInputTemplate ?? ''
        })
        context = withLinkedIssueDraftContext(context, sameRepoLinkedIssue)
        const localEnv = await prepareLocalCommitMessageAgentEnv(
          resolvedSettings.params.agentId,
          this.host.getCommitMessageAgentEnvironment?.(),
          localAgentRuntimeTargetForTarget(target)
        )
        if (!localEnv.ok) {
          return {
            success: false,
            error: localEnv.error,
            ...textGenerationFailureCodeFields(localEnv)
          }
        }
        if (isCanceled()) {
          return CANCELED_GENERATION_RESULT
        }
        return generateCommitMessageFromContext(
          context,
          resolvedSettings.params,
          localTextGenerationTargetForTarget(target, localEnv.env)
        )
      }
    )
  }

  async cancelRuntimeGenerateCommitMessage(worktreeSelector: string): Promise<{ ok: true }> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    const route = runtimeGitRouteForTarget(target)
    // SSH cancel must not touch the path-keyed local registry and abort unrelated same-path generation.
    if (route.kind === 'ssh') {
      return { ok: true }
    }
    cancelGenerateCommitMessageLocal(target.worktree.path)
    return { ok: true }
  }

  async generateRuntimePullRequestFields(
    worktreeSelector: string,
    input: {
      base: string
      title: string
      body: string
      draft: boolean
      provider?: HostedReviewProvider
      useTemplate?: boolean
    },
    settingsOverride?: RuntimeCommitMessageSettingsOverride
  ): Promise<GeneratePullRequestFieldsResult> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    const route = runtimeGitRouteForTarget(target)
    const discoveryHostKey =
      settingsOverride?.commitMessageDiscoveryHostKey ??
      getCommitMessageModelDiscoveryHostKey(route.kind === 'ssh' ? route.connectionId : null)
    const resolvedSettings = settingsOverride?.sourceControlAiResolvedParams
      ? {
          ok: true as const,
          params: settingsOverride.sourceControlAiResolvedParams
        }
      : resolveCommitMessageSettings(
          getRuntimeGitGenerationSettings(
            this.host.getRuntimeSettings(),
            settingsOverride,
            'pullRequest'
          ),
          discoveryHostKey,
          'pullRequest',
          target.repo ?? null
        )
    if (!resolvedSettings.ok) {
      return {
        success: false,
        error: resolvedSettings.error,
        ...textGenerationFailureCodeFields(resolvedSettings)
      }
    }

    if (route.kind === 'ssh') {
      return { success: false, error: sshHostNotServedMessage(route.connectionId) }
    }
    const issueMeta = linkedIssueMetaForTarget(this.host, target)
    const linkedIssueDetailsPromise = loadPullRequestLinkedIssue({
      meta: issueMeta,
      provider: input.provider,
      repoPath: target.worktree.path,
      localGitOptions: {
        ...localGitOptionsForTarget(target),
        admissionTier: 'interactive'
      }
    })
    void linkedIssueDetailsPromise.catch(() => undefined)
    let context: Awaited<ReturnType<typeof getPullRequestDraftContext>>
    try {
      const currentBody = await resolveHostedReviewBodyForGeneration({
        body: input.body,
        repoPath: target.worktree.path,
        provider: input.provider,
        useTemplate: input.useTemplate
      })
      context = await getPullRequestDraftContext(pullRequestDraftGitExec(target), {
        base: input.base,
        currentTitle: input.title,
        currentBody,
        currentDraft: input.draft
      })
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to prepare branch for PR details.'
      }
    }
    if (!context) {
      return { success: false, ...textGenerationFailure('noBranchChanges') }
    }
    const linkedIssueDetails = await linkedIssueDetailsPromise
    const templateLinkedIssue = await resolvePullRequestTemplateLinkedIssue({
      meta: issueMeta,
      provider: input.provider,
      linkedIssueDetails,
      commandInputTemplate: resolvedSettings.params.commandInputTemplate ?? '',
      repoPath: target.worktree.path,
      repoId: target.repo?.id ?? target.worktree.repoId,
      repo: target.repo ?? null,
      localGitOptions: { ...localGitOptionsForTarget(target), admissionTier: 'interactive' }
    })
    context = {
      ...withLinkedIssueDraftContext(context, templateLinkedIssue),
      ...(input.provider ? { provider: input.provider } : {}),
      ...(linkedIssueDetails ? { linkedIssueDetails } : {})
    }

    const localEnv = await prepareLocalCommitMessageAgentEnv(
      resolvedSettings.params.agentId,
      this.host.getCommitMessageAgentEnvironment?.(),
      localAgentRuntimeTargetForTarget(target)
    )
    if (!localEnv.ok) {
      return { success: false, error: localEnv.error, ...textGenerationFailureCodeFields(localEnv) }
    }
    return generatePullRequestFieldsFromContext(
      context,
      resolvedSettings.params,
      localTextGenerationTargetForTarget(target, localEnv.env)
    )
  }

  async cancelRuntimeGeneratePullRequestFields(worktreeSelector: string): Promise<{ ok: true }> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    const route = runtimeGitRouteForTarget(target)
    if (route.kind === 'ssh') {
      return { ok: true }
    }
    cancelGeneratePullRequestFieldsLocal(target.worktree.path)
    return { ok: true }
  }

  async discoverRuntimeCommitMessageModels(
    worktreeSelector: string,
    agentId: string,
    settingsOverride?: Pick<RuntimeCommitMessageSettingsOverride, 'agentCmdOverrides'>,
    forTextGeneration = false
  ): Promise<DiscoverCommitMessageModelsResult> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    const typedAgentId = agentId as TuiAgent
    const runtimeSettings = this.host.getRuntimeSettings()
    const agentCommandOverride =
      settingsOverride?.agentCmdOverrides?.[typedAgentId] ??
      runtimeSettings.agentCmdOverrides?.[typedAgentId]
    const route = runtimeGitRouteForTarget(target)
    if (route.kind === 'ssh') {
      return {
        success: false,
        error: `No git provider for connection "${route.connectionId}"`
      }
    }
    const wslDistro = localWslDistroForModelDiscovery(target)
    if (typedAgentId === 'claude' && !wslDistro && !agentCommandOverride?.trim()) {
      const fromCatalog = await discoverClaudeModelsFromHostCatalog(
        () => this.host.getStructuredAgentModelCatalog?.() ?? Promise.resolve(undefined),
        target.worktree.path,
        runtimeSettings,
        forTextGeneration
      )
      if (fromCatalog) {
        return fromCatalog
      }
    }
    if (wslDistro) {
      try {
        await assertWslDistroRunningForExec(wslDistro)
      } catch (error) {
        return { success: false, error: errorMessage(error) }
      }
    }
    const localEnv = await prepareLocalCommitMessageAgentEnv(
      typedAgentId,
      this.host.getCommitMessageAgentEnvironment?.(),
      wslDistro ? { runtime: 'wsl', wslDistro } : { runtime: 'host' }
    )
    if (!localEnv.ok) {
      return { success: false, error: localEnv.error }
    }
    return discoverCommitMessageModelsLocal(typedAgentId, localEnv.env, agentCommandOverride, {
      cwd: target.worktree.path,
      wslDistro
    })
  }
}
