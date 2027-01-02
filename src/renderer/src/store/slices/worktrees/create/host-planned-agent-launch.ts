import type { RpcResultByMethod } from '../../../../../../shared/rpc-contract/rpc-result-by-method'
import { isRuntimeCompatBlockError } from '@/runtime/rpc/compatibility/runtime-protocol-compat'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { isWriteKnownFailed } from '@/runtime/rpc/calls/remembered-runtime-write'
import { runtimeEnvironmentSupportsCapability } from '@/runtime/rpc/compatibility/runtime-capability-proof'
import { isRuntimeRequestUnsent, RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { AGENT_LAUNCH_RUNTIME_CAPABILITY } from '../../../../../../shared/agent-launch/contracts/agent-launch-runtime-capability'
import { captureRuntimeEnvironmentRequestRevision } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import type { RuntimeStatus } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { RETRY_NOT_REPLAYABLE_CODE } from '#shared/orchestration/orchestration-retry-request-id'
import { WORKTREE_CREATE_COLLISION_CODE } from '#shared/new-workspace/worktree-create-collision'
import {
  WORKTREE_CREATE_AGENT_OPTIONS_RUNTIME_CAPABILITY,
  WORKTREE_CREATE_HOST_OWNED_SETTINGS_RUNTIME_CAPABILITY,
  WORKTREE_CREATE_REPLAY_ONLY_RUNTIME_CAPABILITY
} from '../../../../../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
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
  clientCreateSettings: ClientWorktreeCreateSettings
): Promise<CreatedWorktreeResult> {
  // A host that owns these settings is edited from Settings; sending ours would override what the user set there.
  let hostOwnsCreateSettings = await hostSupportsCapability(
    environmentId,
    WORKTREE_CREATE_HOST_OWNED_SETTINGS_RUNTIME_CAPABILITY
  )
  const { delivery } = attempt
  let resent = delivery?.mayExist && !attempt.withoutRetryKey ? delivery.sent : undefined
  const send = async (): Promise<RpcResultByMethod['worktree.create']> => {
    const mayExist = delivery?.mayExist === true
    const ownCheck = unanswered || mayExist
    looksUp &&= mayExist
    let sent = false
    try {
      const created = await callRuntimeRpc<RpcResultByMethod['worktree.create']>(
        { kind: 'environment', environmentId },
        'worktree.create',
        ownCheck ? undefined : params(),
        {
          timeoutMs: 10 * 60_000,
          // Creating a workspace is the user's act: it may wake an idle-stopped WSL host (#46567).
          wake: true,
          ...(ownCheck ? byOwnCheck : {}),
          // A downgraded host would drop the lookup flag and create again.
          ...(mayExist ? { pinCompatibilityRuntimeId: true } : {}),
          beforeSend: () => {
            sent = true
            if (delivery && !attempt.withoutRetryKey && !resent) {
              const { parentWorkspace, crossStoreParent, crossStoreParentInferredFrom } = attempt
              delivery.sent = {
                parentWorkspace,
                crossStoreParent,
                crossStoreParentInferredFrom,
                settings: clientCreateSettings
              }
            }
          }
        }
      )
      if (delivery) {
        delivery.mayExist = true
      }
      return created
    } catch (error) {
      if (delivery && sent) {
        delivery.mayExist = mayExistAfter(error, mayExist, looksUp && !attempt.withoutRetryKey)
        if (isParentRefusal(error)) {
          delivery.sent = undefined
        }
        if (attempt.withoutRetryKey && looksUp && isOutcomeOpen(error)) {
          throw Object.assign(new Error('The lost create has no key to look it up by.'), {
            code: RETRY_NOT_REPLAYABLE_CODE
          })
        }
      }
      throw error
    }
  }
  const call = async (): Promise<CreatedWorktreeResult> => ({
    ...(await send()),
    ...(hostOwnsCreateSettings ? { hostOwnsCreateSettings: true as const } : {}),
    ...(hostPlansLaunch && !creationLaunch && !agentRefused ? { hostPlannedStartup: true } : {})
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
  let agentRefused = false
  let looksUp = false
  let legacyRequest: WorktreeCreateRequest | undefined
  const withLegacy = (): WorktreeCreateRequest => (legacyRequest ??= withLegacyStartup(request))
  const params = (): Record<string, unknown> => {
    const { settings, ...parent } = resent ?? { settings: clientCreateSettings }
    const asked = { ...attempt, ...parent }
    return {
      ...(hostPlansLaunch && !agentRefused
        ? creationLaunch
          ? buildRuntimeWorktreeCreateParams(request, asked, undefined, creationLaunch)
          : buildRuntimeWorktreeCreateParams(withLegacy(), asked, launch)
        : buildRuntimeWorktreeCreateParams(withLegacy(), asked)),
      // Why: an older host's own store defaults would otherwise override the user's choices.
      ...(hostOwnsCreateSettings ? {} : settings),
      ...(looksUp && !attempt.withoutRetryKey ? { clientMutationReplayOnly: true } : {})
    }
  }
  const unanswered =
    hostOwnsCreateSettings === null || (launchCapability !== null && hostPlansLaunch === null)
  // Without an answer the create's own check decides its form, under one pairing; lost once more, nothing is sent.
  const byOwnCheck = {
    expectedEnvironmentPairingRevision: captureRuntimeEnvironmentRequestRevision(environmentId),
    pinCompatibilityRuntimeId: false,
    paramsForStatus: (status: RuntimeStatus | null) => {
      const answered = (capability: string): boolean =>
        status?.capabilities?.includes(capability) === true
      hostOwnsCreateSettings = answered(WORKTREE_CREATE_HOST_OWNED_SETTINGS_RUNTIME_CAPABILITY)
      hostPlansLaunch = launchCapability !== null && answered(launchCapability)
      looksUp =
        delivery?.mayExist === true && answered(WORKTREE_CREATE_REPLAY_ONLY_RUNTIME_CAPABILITY)
      return params()
    }
  }
  const callForKnownAgent = async (): Promise<CreatedWorktreeResult> => {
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
  try {
    return await callForKnownAgent()
  } catch (error) {
    if (!resent || !isParentRefusal(error)) {
      throw error
    }
    // The host made nothing and refuses the earlier parent, so the parent resolved now applies.
    resent = undefined
    return callForKnownAgent()
  }
}

/** A connection refused with the request already out fails as `unauthorized`, not as a lost reply. */
function isOutcomeOpen(error: unknown): boolean {
  return (
    !isWriteKnownFailed(error) ||
    (!isRuntimeRequestUnsent(error) &&
      error instanceof RuntimeRpcCallError &&
      error.code === 'unauthorized')
  )
}

function mayExistAfter(error: unknown, before: boolean, lookedUp: boolean): boolean {
  if (isOutcomeOpen(error)) {
    return true
  }
  // Only the create's own failure, handed back by the lookup, says the earlier send made nothing.
  return before && !(lookedUp && isCreateFailure(error))
}

function isCreateFailure(error: unknown): boolean {
  return (
    isParentRefusal(error) ||
    (error instanceof RuntimeRpcCallError &&
      !isRuntimeRequestUnsent(error) &&
      (error.code === 'runtime_error' || error.code === WORKTREE_CREATE_COLLISION_CODE))
  )
}

function isParentRefusal(error: unknown): boolean {
  return error instanceof RuntimeRpcCallError && error.code.startsWith('LINEAGE_')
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
