import {
  textGenerationFailure,
  textGenerationFailureCodeFields
} from '#shared/text-generation/text-generation-failure-copy'
import type { IpcHandleRegistrar } from '../../lazy-ipc-handle-group'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { ResolvedSourceControlAiGenerationParams } from '#shared/source-control/ai/source-control-ai-operation-resolution'
import type { HostedReviewProvider } from '#shared/source-control/hosted-review/hosted-review-contracts'
import {
  cancelGeneratePullRequestFieldsLocal,
  generatePullRequestFieldsFromContext,
  resolveCommitMessageSettings,
  type GeneratePullRequestFieldsResult
} from '../../../text-generation/commit-message-text-generation'
import { getCommitMessageModelDiscoveryHostKey } from '#shared/source-control/ai/generation/commit-message-host-key'
import { getPullRequestDraftContext } from '../../../text-generation/pull-request-context/pull-request-context'
import { prepareLocalCommitMessageAgentEnv } from '../../../text-generation/execution/commit-message-agent-environment'
import { sshHostNotServedMessage } from '../../../providers/ssh-host-not-served-error'
import { resolveRegisteredWorktreePath } from '../../../workspaces/authorized-roots/registered-worktree-roots-cache'
import { getLocalGitOptionsForRegisteredWorktree } from '../../../workspaces/execution-host/local-worktree-runtime-options'
import { gitExecFileAsync } from '../../../git/command-runner/git-exec-file'
import { withLinkedIssueDraftContext } from '#shared/source-control/ai/recipes/source-control-ai-action-variables'
import { resolveSourceControlAiLinkedIssueMeta } from '../../source-control/source-control-ai-linked-issue'
import { resolveHostedReviewBodyForGeneration } from '../../../source-control/pull-request-template'
import {
  loadPullRequestLinkedIssue,
  resolveSourceControlAiSameRepoLinkedIssue
} from '../../../source-control/pull-request-linked-issue'
import type { FilesystemHandlerContext } from '../filesystem-handler-context'
import {
  getLocalAgentRuntimeTarget,
  getLocalTextGenerationTarget,
  getRepoForSourceControlAi
} from './filesystem-source-control-ai-targets'

export function registerFilesystemGitPullRequestGenerationHandlers(
  context: FilesystemHandlerContext,
  ipc: IpcHandleRegistrar
): void {
  const { store, commitMessageAgentEnv } = context
  ipc.handle(
    'git:generatePullRequestFields',
    async (
      _event,
      args: {
        worktreePath: string
        // Raw (unstripped) meta key; validated against worktreePath before any meta read.
        worktreeId?: string
        repoId?: string
        base: string
        title: string
        body: string
        draft: boolean
        provider?: HostedReviewProvider
        useTemplate?: boolean
        connectionId?: string
        sourceControlAiResolvedParams?: ResolvedSourceControlAiGenerationParams
        sourceControlAi?: GlobalSettings['sourceControlAi']
        agentCmdOverrides?: GlobalSettings['agentCmdOverrides']
      }
    ): Promise<GeneratePullRequestFieldsResult> => {
      const discoveryHostKey = getCommitMessageModelDiscoveryHostKey(args.connectionId ?? null)
      const baseSettings = store.getSettings()
      const requestSettings = {
        ...baseSettings,
        ...(args.sourceControlAi !== undefined ? { sourceControlAi: args.sourceControlAi } : {}),
        ...(args.agentCmdOverrides !== undefined
          ? { agentCmdOverrides: args.agentCmdOverrides }
          : {})
      }
      const resolvedSettings = args.sourceControlAiResolvedParams
        ? { ok: true as const, params: args.sourceControlAiResolvedParams }
        : resolveCommitMessageSettings(
            requestSettings,
            discoveryHostKey,
            'pullRequest',
            await getRepoForSourceControlAi(store, args)
          )
      if (!resolvedSettings.ok) {
        return {
          success: false,
          error: resolvedSettings.error,
          ...textGenerationFailureCodeFields(resolvedSettings)
        }
      }
      if (args.connectionId) {
        return { success: false, error: sshHostNotServedMessage(args.connectionId) }
      }

      const worktreePath = await resolveRegisteredWorktreePath(args.worktreePath, store)
      const gitOptions = getLocalGitOptionsForRegisteredWorktree(
        store,
        args.worktreePath,
        worktreePath
      )
      const issueMeta = resolveSourceControlAiLinkedIssueMeta(store, args, worktreePath)
      const linkedIssueDetailsPromise = loadPullRequestLinkedIssue({
        meta: issueMeta,
        provider: args.provider,
        repoPath: worktreePath,
        localGitOptions: gitOptions
      })
      // Preparation can return before this lookup settles; retain its error for the later await.
      void linkedIssueDetailsPromise.catch(() => undefined)
      let context: Awaited<ReturnType<typeof getPullRequestDraftContext>>
      try {
        const currentBody = await resolveHostedReviewBodyForGeneration({
          body: args.body,
          repoPath: worktreePath,
          provider: args.provider,
          useTemplate: args.useTemplate
        })
        context = await getPullRequestDraftContext(
          (argv, options) =>
            gitExecFileAsync(argv, {
              cwd: worktreePath,
              ...gitOptions,
              ...(options?.maxBuffer === undefined ? {} : { maxBuffer: options.maxBuffer }),
              ...(options?.timeoutMs === undefined && options?.timeout === undefined
                ? {}
                : { timeout: options?.timeoutMs ?? options?.timeout })
            }),
          {
            base: args.base,
            currentTitle: args.title,
            currentBody,
            currentDraft: args.draft
          }
        )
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
      const templateLinkedIssue =
        linkedIssueDetails?.provider === 'github'
          ? linkedIssueDetails.number
          : await resolveSourceControlAiSameRepoLinkedIssue({
              meta: issueMeta,
              repoPath: worktreePath,
              repoId: args.repoId,
              repo: args.repoId ? store.getRepo(args.repoId) : null,
              localGitOptions: { ...gitOptions, admissionTier: 'interactive' }
            })
      context = {
        ...withLinkedIssueDraftContext(context, templateLinkedIssue),
        ...(args.provider ? { provider: args.provider } : {}),
        ...(linkedIssueDetails ? { linkedIssueDetails } : {})
      }
      const localEnv = await prepareLocalCommitMessageAgentEnv(
        resolvedSettings.params.agentId,
        commitMessageAgentEnv,
        getLocalAgentRuntimeTarget(gitOptions)
      )
      if (!localEnv.ok) {
        return {
          success: false,
          error: localEnv.error,
          ...textGenerationFailureCodeFields(localEnv)
        }
      }
      return generatePullRequestFieldsFromContext(
        context,
        resolvedSettings.params,
        getLocalTextGenerationTarget(worktreePath, gitOptions, localEnv.env)
      )
    }
  )

  ipc.handle(
    'git:cancelGeneratePullRequestFields',
    async (_event, args: { worktreePath: string; connectionId?: string }): Promise<void> => {
      if (args.connectionId) {
        return
      }
      const worktreePath = await resolveRegisteredWorktreePath(args.worktreePath, store)
      cancelGeneratePullRequestFieldsLocal(worktreePath)
    }
  )
}
