import type { RpcResultByMethod } from '../../../../../../shared/rpc-contract/rpc-result-by-method'
import { isRuntimeCompatBlockError } from '@/runtime/rpc/compatibility/runtime-protocol-compat'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { runtimeEnvironmentSupportsCapability } from '@/runtime/rpc/compatibility/runtime-capability-proof'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { AGENT_LAUNCH_RUNTIME_CAPABILITY } from '../../../../../../shared/agent-launch/contracts/agent-launch-runtime-capability'
import {
  WORKTREE_CREATE_AGENT_OPTIONS_RUNTIME_CAPABILITY,
  WORKTREE_CREATE_CLIENT_HOOK_SETTINGS_RUNTIME_CAPABILITY,
  WORKTREE_CREATE_HOST_OWNED_SETTINGS_RUNTIME_CAPABILITY
} from '../../../../../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import type { ShippedRepoHookSettings } from '../../../../../../shared/workspace-setup/orca-yaml-hook-types'
import type { CreateWorktreeResult } from '../../../../../../shared/worktree/create-types'
import type { ClientWorktreeCreateSettings } from './client-worktree-create-settings'
import {
  buildRuntimeWorktreeCreateParams,
  type CreatedWorktreeResult,
  type HostAgentLaunch,
  type WorktreeCreateAttempt,
  type WorktreeCreateRequest
} from './worktree-create-payload'

/** Choose one planner for paired-host create: capable host settings or universally accepted desktop-built command. */
export async function createWorktreeOnRuntimeHost(
  environmentId: string,
  request: WorktreeCreateRequest,
  attempt: WorktreeCreateAttempt,
  clientCreateSettings: ClientWorktreeCreateSettings,
  clientHookSettings?: ShippedRepoHookSettings,
  onHookSettingsAccepted?: () => void
): Promise<CreatedWorktreeResult> {
  // A host that owns these settings is edited from Settings; sending ours would override what the user set there.
  const hostOwnsCreateSettings = await hostSupportsCapability(
    environmentId,
    WORKTREE_CREATE_HOST_OWNED_SETTINGS_RUNTIME_CAPABILITY
  )
  // Older hosts strip hookSettings and simply warn when an explicit setup run finds no script there.
  const hostSupportsHookSettings = await hostSupportsCapability(
    environmentId,
    WORKTREE_CREATE_CLIENT_HOOK_SETTINGS_RUNTIME_CAPABILITY
  )
  const hostAcceptsHookSettings =
    (clientHookSettings !== undefined || onHookSettingsAccepted !== undefined) &&
    hostSupportsHookSettings
  assertLegacyHostSetupApproved(request, hostSupportsHookSettings)
  const call = async (
    launch?: HostAgentLaunch,
    creationLaunch?: NonNullable<WorktreeCreateRequest['options']>['creationAgentLaunch']
  ): Promise<CreatedWorktreeResult> => {
    const created = await callRuntimeRpc<CreateWorktreeResult>(
      { kind: 'environment', environmentId },
      'worktree.create',
      {
        ...buildRuntimeWorktreeCreateParams(
          request,
          attempt,
          launch,
          creationLaunch,
          hostAcceptsHookSettings ? clientHookSettings : undefined
        ),
        // Why: an older host's own store defaults would otherwise override the user's choices.
        ...(hostOwnsCreateSettings ? {} : clientCreateSettings)
      },
      // Creating a workspace is the user's act: it may wake an idle-stopped WSL host (#46567).
      { timeoutMs: 10 * 60_000, wake: true }
    )
    // Why: only a host that took the settings and created the workspace can have left a script behind.
    if (hostAcceptsHookSettings) {
      onHookSettingsAccepted?.()
    }
    return {
      ...created,
      ...(hostOwnsCreateSettings ? { hostOwnsCreateSettings: true as const } : {})
    }
  }
  const creationLaunch = request.options?.creationAgentLaunch
  if (
    creationLaunch &&
    (await hostSupportsCapability(environmentId, WORKTREE_CREATE_AGENT_OPTIONS_RUNTIME_CAPABILITY))
  ) {
    try {
      return await call(undefined, creationLaunch)
    } catch (error) {
      if (!isUnknownAgentRefusal(error)) {
        throw error
      }
    }
  }
  if (request.options?.legacyStartup) {
    const startup = request.options.legacyStartup()
    request = {
      ...request,
      startup,
      options: {
        ...request.options,
        startupDraft: startup ? undefined : request.options.startupDraft
      }
    }
  }
  const launch = request.options?.hostAgentLaunch
  if (!launch || !(await hostSupportsCapability(environmentId, AGENT_LAUNCH_RUNTIME_CAPABILITY))) {
    return call()
  }
  try {
    return { ...(await call(launch)), hostPlannedStartup: true }
  } catch (error) {
    if (!isUnknownAgentRefusal(error)) {
      throw error
    }
    // Why: a host older than the agent refuses its name while validating, before creating anything.
    return call()
  }
}

export function assertLegacyHostSetupApproved(
  request: Pick<
    WorktreeCreateRequest,
    'setupDecision' | 'options' | 'approvedSetupHash' | 'approvedSetupHashes'
  >,
  hostSupportsHookSettings: boolean
): void {
  if (
    !hostSupportsHookSettings &&
    request.setupDecision !== 'skip' &&
    !request.options?.approvedSetupHash &&
    !request.options?.approvedSetupHashes?.length
  ) {
    throw new Error(
      'This workspace host cannot verify setup approval. Update Orca on the host or skip setup and retry.'
    )
  }
}

/** A failed read-only probe keeps the older plan; a compat block still stops the create. */
async function hostSupportsCapability(environmentId: string, capability: string): Promise<boolean> {
  try {
    return await runtimeEnvironmentSupportsCapability(environmentId, capability)
  } catch (error) {
    if (isRuntimeCompatBlockError(error)) {
      throw error
    }
    return false
  }
}

function isUnknownAgentRefusal(error: unknown): boolean {
  return (
    error instanceof RuntimeRpcCallError &&
    error.code === 'invalid_argument' &&
    error.message === 'Unknown TUI agent'
  )
}
