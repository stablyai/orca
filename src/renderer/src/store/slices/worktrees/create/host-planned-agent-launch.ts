import type { RpcResultByMethod } from '../../../../../../shared/rpc-contract/rpc-result-by-method'
import { isRuntimeCompatBlockError } from '@/runtime/rpc/compatibility/runtime-protocol-compat'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { runtimeEnvironmentSupportsCapability } from '@/runtime/rpc/compatibility/runtime-capability-proof'
import { ensureRuntimeEnvironmentCompatible } from '@/runtime/rpc/compatibility/runtime-compatibility-probe'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { AGENT_LAUNCH_RUNTIME_CAPABILITY } from '../../../../../../shared/agent-launch/contracts/agent-launch-runtime-capability'
import {
  WORKTREE_CREATE_AGENT_OPTIONS_RUNTIME_CAPABILITY,
  WORKTREE_CREATE_HOST_OWNED_SETTINGS_RUNTIME_CAPABILITY
} from '../../../../../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import type { ClientWorktreeCreateSettings } from './client-worktree-create-settings'
import {
  buildRuntimeWorktreeCreateParams,
  type CreatedWorktreeResult,
  type HostAgentLaunch,
  type WorktreeCreateAttempt,
  type WorktreeCreateRequest
} from './worktree-create-payload'

const CREATE_TIMEOUT_MS = 10 * 60_000

/** Choose one planner for paired-host create: capable host settings or universally accepted desktop-built command. */
export async function createWorktreeOnRuntimeHost(
  environmentId: string,
  request: WorktreeCreateRequest,
  attempt: WorktreeCreateAttempt,
  clientCreateSettings: ClientWorktreeCreateSettings
): Promise<CreatedWorktreeResult> {
  // A host that owns these settings is edited from Settings; sending ours would override what the user set there.
  let hostOwnsCreateSettings = await hostSupportsCapability(
    environmentId,
    WORKTREE_CREATE_HOST_OWNED_SETTINGS_RUNTIME_CAPABILITY
  )
  const call = async (
    launch?: HostAgentLaunch,
    creationLaunch?: NonNullable<WorktreeCreateRequest['options']>['creationAgentLaunch']
  ): Promise<CreatedWorktreeResult> => ({
    ...(await callRuntimeRpc<RpcResultByMethod['worktree.create']>(
      { kind: 'environment', environmentId },
      'worktree.create',
      {
        ...buildRuntimeWorktreeCreateParams(request, attempt, launch, creationLaunch),
        // Why: an older host's own store defaults would otherwise override the user's choices.
        ...(hostOwnsCreateSettings ? {} : clientCreateSettings)
      },
      // Creating a workspace is the user's act: it may wake an idle-stopped WSL host (#46567).
      { timeoutMs: CREATE_TIMEOUT_MS, wake: true }
    )),
    ...(hostOwnsCreateSettings ? { hostOwnsCreateSettings: true as const } : {})
  })
  const creationLaunch = request.options?.creationAgentLaunch
  const launch = request.options?.hostAgentLaunch
  const launchCapability = creationLaunch
    ? WORKTREE_CREATE_AGENT_OPTIONS_RUNTIME_CAPABILITY
    : launch
      ? AGENT_LAUNCH_RUNTIME_CAPABILITY
      : null
  let hostPlansLaunch =
    launchCapability && (await hostSupportsCapability(environmentId, launchCapability))
  if (hostOwnsCreateSettings === null || (launchCapability && hostPlansLaunch === null)) {
    // The create's own check, made before its form is chosen: lost once more, nothing is sent.
    const status = await ensureRuntimeEnvironmentCompatible(environmentId, {
      timeoutMs: CREATE_TIMEOUT_MS,
      wake: true,
      personAsked: true
    })
    const answered = (capability: string): boolean =>
      status?.capabilities?.includes(capability) === true
    hostOwnsCreateSettings = answered(WORKTREE_CREATE_HOST_OWNED_SETTINGS_RUNTIME_CAPABILITY)
    hostPlansLaunch = launchCapability !== null && answered(launchCapability)
  }
  if (creationLaunch && hostPlansLaunch) {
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
  if (!launch || creationLaunch || !hostPlansLaunch) {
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

/** Null when the host gave no answer: that is not an older host. A compat block still stops the create. */
async function hostSupportsCapability(
  environmentId: string,
  capability: string
): Promise<boolean | null> {
  try {
    return await runtimeEnvironmentSupportsCapability(environmentId, capability)
  } catch (error) {
    if (isRuntimeCompatBlockError(error)) {
      throw error
    }
    return null
  }
}

function isUnknownAgentRefusal(error: unknown): boolean {
  return (
    error instanceof RuntimeRpcCallError &&
    error.code === 'invalid_argument' &&
    error.message === 'Unknown TUI agent'
  )
}
