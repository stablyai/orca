import { isRuntimeCompatBlockError } from '@/runtime/rpc/compatibility/runtime-protocol-compat'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import {
  runtimeEnvironmentCapabilityProof,
  runtimeEnvironmentSupportsCapability
} from '@/runtime/rpc/compatibility/runtime-capability-proof'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import type { RpcResultByMethod } from '../../../../../../shared/rpc-contract/rpc-result-by-method'
import { AGENT_LAUNCH_RUNTIME_CAPABILITY } from '../../../../../../shared/agent-launch/contracts/agent-launch-runtime-capability'
import { captureRuntimeEnvironmentRequestRevision } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import type { RuntimeStatus } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  WORKTREE_CREATE_AGENT_OPTIONS_RUNTIME_CAPABILITY,
  WORKTREE_CREATE_CLIENT_HOOK_SETTINGS_RUNTIME_CAPABILITY,
  WORKTREE_CREATE_HOST_OWNED_SETTINGS_RUNTIME_CAPABILITY
} from '../../../../../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import type { ShippedRepoHookSettings } from '#shared/workspace-setup/orca-yaml-hook-types'
import type { ClientWorktreeCreateSettings } from './client-worktree-create-settings'
import {
  buildRuntimeWorktreeCreateParams,
  type CreatedWorktreeResult,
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
  let hostOwnsCreateSettings = await hostSupportsCapability(
    environmentId,
    WORKTREE_CREATE_HOST_OWNED_SETTINGS_RUNTIME_CAPABILITY
  )
  // Older hosts strip hookSettings and simply warn when an explicit setup run finds no script there.
  const shipsHookSettings = clientHookSettings !== undefined || onHookSettingsAccepted !== undefined
  const hookSettingsProof = await hostCapabilityProof(
    environmentId,
    WORKTREE_CREATE_CLIENT_HOOK_SETTINGS_RUNTIME_CAPABILITY
  )
  let hostSupportsHookSettings = hookSettingsProof?.supported ?? null
  const call = async (): Promise<CreatedWorktreeResult> => {
    const created = await callRuntimeRpc<RpcResultByMethod['worktree.create']>(
      { kind: 'environment', environmentId },
      'worktree.create',
      unanswered ? undefined : params(),
      // Creating a workspace is the user's act: it may wake an idle-stopped WSL host (#46567).
      {
        timeoutMs: 10 * 60_000,
        wake: true,
        ...(unanswered ? byOwnCheck : {}),
        ...(shipsHookSettings && hookSettingsProof?.supported
          ? {
              expectedEnvironmentRuntimeId: hookSettingsProof.runtimeId,
              expectedEnvironmentPairingRevision: hookSettingsProof.pairingRevision
            }
          : {})
      }
    )
    // Why: only a host that took the settings and created the workspace can have left a script behind.
    if (shipsHookSettings && hostSupportsHookSettings) {
      onHookSettingsAccepted?.()
    }
    return {
      ...created,
      ...(hostOwnsCreateSettings ? { hostOwnsCreateSettings: true as const } : {}),
      ...(hostPlansLaunch && !creationLaunch && !agentRefused ? { hostPlannedStartup: true } : {})
    }
  }
  const creationLaunch = request.options?.creationAgentLaunch
  const launch = request.options?.hostAgentLaunch
  const launchCapability = creationLaunch
    ? WORKTREE_CREATE_AGENT_OPTIONS_RUNTIME_CAPABILITY
    : launch
      ? AGENT_LAUNCH_RUNTIME_CAPABILITY
      : null
  let hostPlansLaunch =
    launchCapability && (await hostSupportsCapability(environmentId, launchCapability))
  let agentRefused = false
  let legacyRequest: WorktreeCreateRequest | undefined
  const withLegacy = (): WorktreeCreateRequest => (legacyRequest ??= withLegacyStartup(request))
  const params = (): Record<string, unknown> => {
    assertLegacyHostSetupApproved(request, hostSupportsHookSettings === true)
    const hookSettings = hostSupportsHookSettings ? clientHookSettings : undefined
    const planned = hostPlansLaunch && !agentRefused
    return {
      ...(planned && creationLaunch
        ? buildRuntimeWorktreeCreateParams(
            request,
            attempt,
            undefined,
            creationLaunch,
            hookSettings
          )
        : buildRuntimeWorktreeCreateParams(
            withLegacy(),
            attempt,
            planned ? launch : undefined,
            undefined,
            hookSettings
          )),
      // Why: an older host's own store defaults would otherwise override the user's choices.
      ...(hostOwnsCreateSettings ? {} : clientCreateSettings)
    }
  }
  const unanswered =
    hostOwnsCreateSettings === null ||
    hostSupportsHookSettings === null ||
    (launchCapability !== null && hostPlansLaunch === null)
  // Without an answer the create's own check decides its form, under one pairing; lost once more, nothing is sent.
  const byOwnCheck = {
    expectedEnvironmentPairingRevision: captureRuntimeEnvironmentRequestRevision(environmentId),
    // Shipped scripts go only to the runtime that said it takes them.
    pinCompatibilityRuntimeId: shipsHookSettings,
    paramsForStatus: (status: RuntimeStatus | null) => {
      const answered = (capability: string): boolean =>
        status?.capabilities?.includes(capability) === true
      hostOwnsCreateSettings = answered(WORKTREE_CREATE_HOST_OWNED_SETTINGS_RUNTIME_CAPABILITY)
      hostPlansLaunch = launchCapability !== null && answered(launchCapability)
      hostSupportsHookSettings = answered(WORKTREE_CREATE_CLIENT_HOOK_SETTINGS_RUNTIME_CAPABILITY)
      return params()
    }
  }
  try {
    return await call()
  } catch (error) {
    if (!hostPlansLaunch || !isUnknownAgentRefusal(error)) {
      throw error
    }
    // Why: a host older than the agent refuses its name while validating, before creating anything.
    agentRefused = true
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

async function hostCapabilityProof(environmentId: string, capability: string) {
  try {
    return await runtimeEnvironmentCapabilityProof(environmentId, capability)
  } catch (error) {
    if (isRuntimeCompatBlockError(error)) {
      throw error
    }
    return undefined
  }
}

function isUnknownAgentRefusal(error: unknown): boolean {
  return (
    error instanceof RuntimeRpcCallError &&
    error.code === 'invalid_argument' &&
    error.message === 'Unknown TUI agent'
  )
}

function withLegacyStartup(request: WorktreeCreateRequest): WorktreeCreateRequest {
  if (!request.options?.legacyStartup) {
    return request
  }
  const startup = request.options.legacyStartup()
  return {
    ...request,
    startup,
    options: {
      ...request.options,
      startupDraft: startup ? undefined : request.options.startupDraft
    }
  }
}
