import { orLostAnswer } from '#shared/backend/backend-document-ipc'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { ClientWorktreeCreateSettings } from './client-worktree-create-settings'
import { createWorktreeOnRuntimeHost } from './host-planned-agent-launch'
import { adoptRuntimeProvisionedRoot } from './runtime-provisioned-root-adoption'
import { isRuntimeLineageParentMissingError } from '../listing/runtime-worktree-rpc-errors'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import {
  buildLocalWorktreeCreateArgs,
  type CreatedWorktreeResult,
  type WorktreeCreateAttempt,
  type WorktreeCreateRequest
} from './worktree-create-payload'
import { withoutRefusedInferredParent } from './worktree-create-cross-store-parent'
import type { CreateAttemptOutcome } from './worktree-create-parent-pick'
import type { ShippedRepoHookSettings } from '#shared/workspace-setup/orca-yaml-hook-types'

type ClientHookSettingsForAttempt = {
  hookSettings?: ShippedRepoHookSettings
  onAccepted?: () => void
}

/** One create on its host; a refused inferred parent retries unnested, a missing one drops the parent. */
export async function runCreateAttempt(
  request: WorktreeCreateRequest,
  attempt: WorktreeCreateAttempt,
  target: RuntimeClientTarget,
  clientCreateSettings: ClientWorktreeCreateSettings = {},
  clientHookSettings?: ShippedRepoHookSettings,
  onHookSettingsAccepted?: () => void,
  refreshClientHookSettings?: () => ClientHookSettingsForAttempt
): Promise<CreateAttemptOutcome> {
  const provisionedRoot = request.options?.provisionedRoot
  const create = async (
    parentWorkspace: WorktreeCreateAttempt['parentWorkspace']
  ): Promise<CreatedWorktreeResult> => {
    const refreshed = refreshClientHookSettings?.()
    const hookSettings = refreshed ? refreshed.hookSettings : clientHookSettings
    const onAccepted = refreshed ? refreshed.onAccepted : onHookSettingsAccepted
    return provisionedRoot
      ? target.kind === 'environment'
        ? await adoptRuntimeProvisionedRoot(
            target,
            request,
            { ...attempt, parentWorkspace },
            provisionedRoot
          )
        : await window.api.worktrees.adoptProvisionedRoot({
            ...buildLocalWorktreeCreateArgs(request, { ...attempt, parentWorkspace }),
            ...provisionedRoot
          })
      : target.kind === 'local'
        ? // Why local can still reject on the parent: paired web clients route this API to their host.
          await orLostAnswer(
            window.api.worktrees.create(
              buildLocalWorktreeCreateArgs(request, { ...attempt, parentWorkspace })
            )
          )
        : await createWorktreeOnRuntimeHost(
            target.environmentId,
            request,
            { ...attempt, parentWorkspace },
            clientCreateSettings,
            hookSettings,
            onAccepted
          )
  }
  try {
    return { result: await create(attempt.parentWorkspace), droppedParent: false }
  } catch (error) {
    // A Retry that asks for something else by now, such as another agent, is a create of its own.
    if (
      !attempt.withoutRetryKey &&
      error instanceof RuntimeRpcCallError &&
      error.code === 'request_mismatch'
    ) {
      const unkeyed: WorktreeCreateAttempt = { ...attempt, withoutRetryKey: true }
      return await runCreateAttempt(
        request,
        unkeyed,
        target,
        clientCreateSettings,
        clientHookSettings,
        onHookSettingsAccepted,
        refreshClientHookSettings
      )
    }
    const unnested = withoutRefusedInferredParent(attempt, error)
    if (unnested) {
      return await runCreateAttempt(
        request,
        unnested,
        target,
        clientCreateSettings,
        clientHookSettings,
        onHookSettingsAccepted,
        refreshClientHookSettings
      )
    }
    if (!attempt.parentWorkspace || !isRuntimeLineageParentMissingError(error)) {
      throw error
    }
    return { result: await create(undefined), droppedParent: true }
  }
}
