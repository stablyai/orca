import type { z } from 'zod'
import type { WorktreeCreate } from '../../../../../shared/rpc-contract/workspaces/worktree-create-params'
import type { WorkspaceProviderTarget } from '../../../../../shared/worktree/creation/workspace-provider-target'
import { worktreeCreateDedupeOptions } from '../../../workspaces/creation/worktree-create-idempotency'
import { InvalidArgumentError, type RpcContext } from '../../core'
import { worktreeCreateRepoSelector } from './worktree-create-args'

export async function createProviderWorktreeFromRpc(
  params: z.infer<typeof WorktreeCreate>,
  target: WorkspaceProviderTarget,
  context: RpcContext
) {
  if (
    context.caller?.kind !== 'local-cli' ||
    context.clientKind ||
    context.pairedDeviceId ||
    context.plugin ||
    (context.callerScope && context.callerScope.kind !== 'owner')
  ) {
    throw new InvalidArgumentError('Only the local desktop CLI can create on a provider.')
  }
  const { name, baseBranch, branchNameOverride, createdWithAgent } = params
  if (!name?.trim()) {
    throw new InvalidArgumentError('A provider workspace needs a name.')
  }
  if (
    params.activate ||
    params.runHooks ||
    params.setupDecision === 'run' ||
    params.parentWorkspace ||
    params.parentWorktree ||
    params.crossStoreParent ||
    params.sparseCheckout ||
    params.startupAgent ||
    params.startupCommand ||
    params.selectedGitMemberIds ||
    params.automationProvenanceRequest
  ) {
    throw new InvalidArgumentError(
      'Provider creates do not support activation, parents, setup overrides, sparse checkout, startup commands or member selection.'
    )
  }
  return context.runtime.dedupeWorktreeCreate(worktreeCreateDedupeOptions(params), () =>
    context.runtime.createManagedProviderWorkspace(
      worktreeCreateRepoSelector(params),
      { target, name, baseBranch, branchNameOverride, createdWithAgent },
      context.signal
    )
  )
}
