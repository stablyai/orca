import { TEXT_GENERATION_CLIENT_TIMEOUT_MS } from '../../../../../shared/text-generation/text-generation-client-timeout'
import {
  resolveLocalWorktreePath,
  type RuntimeDiscoverCommitMessageModelsResult,
  type RuntimeGitContext
} from './runtime-git-client-context'
import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'
import { toRuntimeWorktreeSelector } from '../../rpc/targets/runtime-worktree-selector'
import { DOUBAO_SSH_MODEL_DISCOVERY_CAPABILITY } from '../../../../../shared/source-control/runtime/source-control-runtime-capabilities'
import { runtimeEnvironmentSupportsCapability } from '../../rpc/compatibility/runtime-capability-proof'
import { getRuntimeEnvironmentRevision } from '../../rpc/environment-revisions/runtime-environment-revision'
import { translate } from '@/i18n/i18n'

// Apart from generation so agent pickers list models without the generation error copy.
export async function discoverRuntimeCommitMessageModels(
  context: RuntimeGitContext,
  agentId: string,
  signal?: AbortSignal
): Promise<RuntimeDiscoverCommitMessageModelsResult> {
  const target = context.target
  if (agentId === 'doubao' && context.connectionId && context.worktreeId) {
    const expectedEnvironmentPairingRevision =
      target.kind === 'environment'
        ? getRuntimeEnvironmentRevision(target.environmentId)
        : undefined
    if (
      target.kind === 'environment' &&
      !(await runtimeEnvironmentSupportsCapability(
        target.environmentId,
        DOUBAO_SSH_MODEL_DISCOVERY_CAPABILITY
      ))
    ) {
      return {
        success: false,
        code: 'capability_unsupported',
        error: translate(
          'agentLaunch.updateServer',
          'Update Orca on this workspace’s server, then try again.'
        )
      }
    }
    return callRuntimeRpc<RuntimeDiscoverCommitMessageModelsResult>(
      target,
      'git.discoverCommitMessageModels',
      {
        worktree: toRuntimeWorktreeSelector(context.worktreeId),
        agentId,
        expectedConnectionId: context.connectionId
      },
      { timeoutMs: TEXT_GENERATION_CLIENT_TIMEOUT_MS, expectedEnvironmentPairingRevision, signal }
    )
  }
  if (target.kind === 'local' || !context.worktreeId) {
    return window.api.git.discoverCommitMessageModels({
      agentId,
      worktreePath: resolveLocalWorktreePath(context),
      connectionId: context.connectionId
    }) as Promise<RuntimeDiscoverCommitMessageModelsResult>
  }
  return callRuntimeRpc<RuntimeDiscoverCommitMessageModelsResult>(
    target,
    'git.discoverCommitMessageModels',
    {
      worktree: toRuntimeWorktreeSelector(context.worktreeId),
      agentId,
      ...(context.prefs?.agentCmdOverrides
        ? { agentCmdOverrides: context.prefs.agentCmdOverrides }
        : {})
    },
    { timeoutMs: TEXT_GENERATION_CLIENT_TIMEOUT_MS }
  )
}
