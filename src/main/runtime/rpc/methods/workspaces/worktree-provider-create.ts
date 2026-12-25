import type { z } from 'zod'
import { waitForPromiseWithSignal } from '../../../../../shared/concurrency/abort-signal-reason'
import { MAX_EPHEMERAL_VM_RECIPE_TIMEOUT_SECONDS } from '../../../../../shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-recipe-timeouts'
import type { WorktreeCreate } from '../../../../../shared/rpc-contract/workspaces/worktree-create-params'
import {
  formatWorkspaceProviderTarget,
  type WorkspaceProviderTarget
} from '../../../../../shared/worktree/creation/workspace-provider-target'
import { ProviderWorkspaceCreateError } from '../../../../ephemeral-vm/provider-workspace-create-error'
import { worktreeCreateDedupeOptions } from '../../../workspaces/creation/worktree-create-idempotency'
import { InvalidArgumentError, type RpcContext } from '../../core'
import { worktreeCreateRepoSelector } from './worktree-create-args'

// Budget for create, destroy, and host setup, with time left for the CLI to receive the outcome.
const PROVIDER_CREATE_DEADLINE_MS =
  2 * MAX_EPHEMERAL_VM_RECIPE_TIMEOUT_SECONDS * 1_000 + 45 * 60_000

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
  context.signal?.throwIfAborted()
  const creation = context.runtime.dedupeWorktreeCreate(
    { ...worktreeCreateDedupeOptions(params), retainFailure: true },
    async () => {
      const deadline = new AbortController()
      // A keyed create belongs to its receipt, even if its first connection goes away.
      const signal =
        !params.clientMutationId && context.signal
          ? AbortSignal.any([deadline.signal, context.signal])
          : deadline.signal
      const timer = setTimeout(() => {
        deadline.abort(
          new ProviderWorkspaceCreateError(
            'Provider workspace creation exceeded the server deadline. Check Cloud VMs and saved environments before starting another create.',
            {
              phase: 'deadline-exceeded',
              target: formatWorkspaceProviderTarget(target),
              requestId: params.clientMutationId,
              worktreeCreateOutcome: 'unknown'
            }
          )
        )
      }, PROVIDER_CREATE_DEADLINE_MS)
      timer.unref()
      try {
        signal.throwIfAborted()
        return await waitForPromiseWithSignal(
          context.runtime.createManagedProviderWorkspace(
            worktreeCreateRepoSelector(params),
            { target, name, baseBranch, branchNameOverride, createdWithAgent },
            signal
          ),
          signal
        )
      } finally {
        clearTimeout(timer)
      }
    }
  )
  return waitForPromiseWithSignal(creation, context.signal)
}
