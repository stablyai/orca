import {
  textGenerationFailure,
  textGenerationFailureCodeFields
} from '../../../../shared/text-generation/text-generation-failure-copy'
import { ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../../lazy-ipc-handle-group'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { ResolvedSourceControlAiGenerationParams } from '../../../../shared/source-control/ai/source-control-ai-operation-resolution'
import {
  cancelGenerateCommitMessageLocal,
  generateCommitMessageFromContext,
  resolveCommitMessageSettings
} from '../../../text-generation/commit-message-text-generation'
import type { GenerateCommitMessageResult } from '../../../text-generation/source-control-text-generation-types'
import { getCommitMessageModelDiscoveryHostKey } from '../../../../shared/source-control/ai/generation/commit-message-host-key'
import { getStagedCommitContext } from '../../../git/source-control/mutations/staged-commit-context'
import { SSH_HOST_NOT_SERVED_MESSAGE } from '../../../providers/ssh-host-not-served-error'
import { resolveRegisteredWorktreePath } from '../../worktrees/removal/registered-worktree-roots-cache'
import { getLocalGitOptionsForRegisteredWorktree } from '../../worktrees/local-worktree-runtime-options'
import { withLinkedIssueDraftContext } from '../../../../shared/source-control/ai/recipes/source-control-ai-action-variables'
import { resolveSourceControlAiLinkedIssue } from '../../source-control/source-control-ai-linked-issue'
import { prepareLocalCommitMessageAgentEnv } from '../../../text-generation/execution/commit-message-agent-environment'
import {
  CANCELED_GENERATION_RESULT,
  runCancelableLocalGeneration
} from '../../../text-generation/execution/source-control-generation-lanes'
import type { FilesystemHandlerContext } from '../filesystem-handler-context'
import {
  getLocalAgentRuntimeTarget,
  getLocalTextGenerationTarget,
  getRepoForSourceControlAi
} from './filesystem-source-control-ai-targets'
import { resolveNestedRepositoryPath } from '../../../git/source-control/nested-repository-path'

type GenerateCommitMessageArgs = {
  worktreePath: string
  /** Authorizing worktree when `worktreePath` names a repository nested inside it. */
  rootPath?: string
  // Raw (unstripped) meta key; validated against worktreePath before any meta read.
  worktreeId?: string
  repoId?: string
  connectionId?: string
  sourceControlAiResolvedParams?: ResolvedSourceControlAiGenerationParams
  sourceControlAi?: GlobalSettings['sourceControlAi']
  agentCmdOverrides?: GlobalSettings['agentCmdOverrides']
}

type CancelGenerateCommitMessageArgs = {
  worktreePath: string
  rootPath?: string
  connectionId?: string
}

type NestedGenerateCommitMessageArgs = {
  rootPath: string
  repositoryPath: string
  connectionId?: string
}

/** Resolve the repository Git runs in, plus the registered worktree that authorizes it. */
async function resolveGenerationPaths(
  store: Parameters<typeof resolveRegisteredWorktreePath>[1],
  args: { worktreePath: string; rootPath?: string }
): Promise<{ repositoryPath: string; registeredWorktreePath: string }> {
  if (!args.rootPath) {
    const registeredWorktreePath = await resolveRegisteredWorktreePath(args.worktreePath, store)
    return { repositoryPath: registeredWorktreePath, registeredWorktreePath }
  }
  const registeredWorktreePath = await resolveRegisteredWorktreePath(args.rootPath, store)
  return {
    repositoryPath: await resolveNestedRepositoryPath(registeredWorktreePath, args.worktreePath),
    registeredWorktreePath
  }
}

function createCommitGenerationHandlers(context: FilesystemHandlerContext): {
  generate: (
    event: unknown,
    args: GenerateCommitMessageArgs
  ) => Promise<GenerateCommitMessageResult>
  cancel: (event: unknown, args: CancelGenerateCommitMessageArgs) => Promise<void>
} {
  const { store, commitMessageAgentEnv } = context

  const generate = async (
    _event: unknown,
    args: GenerateCommitMessageArgs
  ): Promise<GenerateCommitMessageResult> => {
    const discoveryHostKey = getCommitMessageModelDiscoveryHostKey(args.connectionId ?? null)
    const baseSettings = store.getSettings()
    const requestSettings = {
      ...baseSettings,
      ...(args.sourceControlAi !== undefined ? { sourceControlAi: args.sourceControlAi } : {}),
      ...(args.agentCmdOverrides !== undefined ? { agentCmdOverrides: args.agentCmdOverrides } : {})
    }
    const resolvedSettings = args.sourceControlAiResolvedParams
      ? { ok: true as const, params: args.sourceControlAiResolvedParams }
      : resolveCommitMessageSettings(
          requestSettings,
          discoveryHostKey,
          'commitMessage',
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
      return { success: false, error: SSH_HOST_NOT_SERVED_MESSAGE }
    }
    const { repositoryPath, registeredWorktreePath } = await resolveGenerationPaths(store, args)
    const gitOptions = getLocalGitOptionsForRegisteredWorktree(
      store,
      args.rootPath ?? args.worktreePath,
      registeredWorktreePath
    )
    return runCancelableLocalGeneration<GenerateCommitMessageResult>(
      'commit-message',
      repositoryPath,
      async (isCanceled) => {
        let context
        try {
          context = await getStagedCommitContext(repositoryPath, {
            ...gitOptions,
            admissionTier: 'interactive'
          })
        } catch (error) {
          console.error('[filesystem] Failed to read staged commit context:', error)
          return {
            success: false,
            ...textGenerationFailure('stagedChangesReadFailed')
          }
        }
        if (!context) {
          return { success: false, ...textGenerationFailure('noStagedChanges') }
        }
        // The linked-issue recipe reads repository metadata the nested flow does not collect.
        if (!args.rootPath) {
          context = withLinkedIssueDraftContext(
            context,
            resolveSourceControlAiLinkedIssue(store, args, repositoryPath)
          )
        }
        const localEnv = await prepareLocalCommitMessageAgentEnv(
          resolvedSettings.params.agentId,
          commitMessageAgentEnv,
          getLocalAgentRuntimeTarget(gitOptions)
        )
        if (!localEnv.ok) {
          return { success: false, error: localEnv.error }
        }
        if (isCanceled()) {
          return CANCELED_GENERATION_RESULT
        }
        return generateCommitMessageFromContext(
          context,
          resolvedSettings.params,
          getLocalTextGenerationTarget(repositoryPath, gitOptions, localEnv.env)
        )
      }
    )
  }

  const cancel = async (_event: unknown, args: CancelGenerateCommitMessageArgs): Promise<void> => {
    if (args.connectionId) {
      return
    }
    const { repositoryPath } = await resolveGenerationPaths(store, args)
    cancelGenerateCommitMessageLocal(repositoryPath)
  }

  return { generate, cancel }
}

export function registerFilesystemGitCommitGenerationHandlers(
  context: FilesystemHandlerContext,
  ipc: IpcHandleRegistrar = ipcMain
): void {
  const { generate, cancel } = createCommitGenerationHandlers(context)
  ipc.handle('git:generateCommitMessage', generate)
  ipc.handle('git:cancelGenerateCommitMessage', cancel)
}

/** The nested channels keep their own names; both flows share one settings and agent pipeline. */
export function registerFilesystemGitNestedCommitGenerationHandlers(
  context: FilesystemHandlerContext,
  ipc: IpcHandleRegistrar = ipcMain
): void {
  const { generate, cancel } = createCommitGenerationHandlers(context)
  const nestedArgs = (args: NestedGenerateCommitMessageArgs): GenerateCommitMessageArgs => ({
    worktreePath: args.repositoryPath,
    rootPath: args.rootPath,
    connectionId: args.connectionId
  })
  ipc.handle('git:nestedGenerateCommitMessage', (_event, args: NestedGenerateCommitMessageArgs) =>
    generate(_event, nestedArgs(args))
  )
  ipc.handle(
    'git:nestedCancelGenerateCommitMessage',
    (_event, args: NestedGenerateCommitMessageArgs) => cancel(_event, nestedArgs(args))
  )
}
