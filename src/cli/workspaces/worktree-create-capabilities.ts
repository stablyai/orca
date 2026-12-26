import {
  AGENT_LAUNCH_AUTO_NAME_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_LOCAL_PRESENTATION_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_PROMPT_CARRY_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_RUNTIME_CAPABILITY
} from '#shared/agent-launch/contracts/agent-launch-runtime-capability'
import { WORKTREE_CREATE_MEMBER_SELECTION_RUNTIME_CAPABILITY } from '#shared/remote-runtime/protocol/worktree-runtime-capabilities'
import { RuntimeClientError, type RuntimeCallOptions } from '../runtime/connection/types'

export function readStatusCapabilities(raw: unknown): readonly string[] | null {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return null
  }
  if (!('capabilities' in raw) || raw.capabilities === undefined) {
    return []
  }
  if (
    !Array.isArray(raw.capabilities) ||
    !raw.capabilities.every((item): item is string => typeof item === 'string')
  ) {
    return null
  }
  return raw.capabilities
}

export function memberResolutionError(
  error: unknown,
  flags: ReadonlyMap<string, string | boolean>,
  requestId?: string,
  operationId?: string
): unknown {
  if (!flags.has('member') || (!requestId && !operationId)) {
    return error
  }
  const cause = error instanceof RuntimeClientError ? error.message : 'Could not resolve --member.'
  if (operationId) {
    return new RuntimeClientError(
      'agent_session_operation_unknown',
      `${cause} The earlier launch may have succeeded. Check the original host and keep --retry-launch ${operationId} on every retry.`,
      { requestSent: false, operationId, launchOutcome: 'unknown' }
    )
  }
  return new RuntimeClientError(
    error instanceof RuntimeClientError ? error.code : 'runtime_error',
    `${cause} The earlier create may have succeeded. Check worktree ps on the original host and keep --retry-request ${requestId} on every retry.`,
    { requestSent: false, requestId, worktreeCreateOutcome: 'unknown' }
  )
}

export function assertAutoNameSupported(
  capabilities: readonly string[] | null,
  operationId?: string
): void {
  if (
    capabilities?.includes(AGENT_LAUNCH_AUTO_NAME_RUNTIME_CAPABILITY) &&
    capabilities.includes(AGENT_LAUNCH_RUNTIME_CAPABILITY) &&
    capabilities.includes(AGENT_LAUNCH_LOCAL_PRESENTATION_RUNTIME_CAPABILITY) &&
    capabilities.includes(AGENT_LAUNCH_PROMPT_CARRY_RUNTIME_CAPABILITY)
  ) {
    return
  }
  const refusal = { requestSent: false, requires: AGENT_LAUNCH_AUTO_NAME_RUNTIME_CAPABILITY }
  if (operationId) {
    throw new RuntimeClientError(
      'agent_session_operation_unknown',
      'This host cannot replay a launch with --auto-name. Check the original execution host and keep the same --retry-launch ID.',
      { ...refusal, operationId, launchOutcome: 'unknown' }
    )
  }
  throw new RuntimeClientError(
    'incompatible_runtime',
    'Update Orca on the execution host before using --auto-name.',
    { ...refusal, effectsApplied: false }
  )
}

export function agentCreateCallOptions(
  create: Record<string, unknown>,
  params: unknown,
  operationId?: string
): RuntimeCallOptions | undefined {
  if (create.autoName !== true) {
    return withMemberSelectionCheck(create, params)
  }
  // A replacement host could silently drop autoName on dispatch.
  return withMemberSelectionCheck(create, params, {
    requestSelection: {
      separateSocketRefusal:
        'This connection cannot confirm --auto-name support on the execution host.',
      paramsForStatus(raw) {
        assertAutoNameSupported(readStatusCapabilities(raw), operationId)
        return params
      }
    }
  })
}

export function assertMemberSelectionSupported(
  capabilities: readonly string[] | null,
  retry?: { operationId: string } | { requestId: string }
): void {
  if (capabilities?.includes(WORKTREE_CREATE_MEMBER_SELECTION_RUNTIME_CAPABILITY)) {
    return
  }
  const refusal = {
    requestSent: false,
    requires: WORKTREE_CREATE_MEMBER_SELECTION_RUNTIME_CAPABILITY
  }
  // Refusing this retry says nothing about what happened on the original host.
  if (retry && 'operationId' in retry) {
    throw new RuntimeClientError(
      'agent_session_operation_unknown',
      'This host cannot replay a launch with --member. Check the original execution host and keep the same --retry-launch ID.',
      { ...refusal, ...retry, launchOutcome: 'unknown' }
    )
  }
  throw new RuntimeClientError(
    'incompatible_runtime',
    retry
      ? 'This host cannot replay a create with --member. The earlier create may have succeeded. Check worktree ps on the original host and keep the same --retry-request ID.'
      : 'Update Orca on the execution host before using --member. This host cannot confirm repository selection.',
    {
      ...refusal,
      ...(retry ? { ...retry, worktreeCreateOutcome: 'unknown' } : { effectsApplied: false })
    }
  )
}

/** Check the same connection that will dispatch the create, including agent starts and replays. */
export function withMemberSelectionCheck(
  create: Record<string, unknown>,
  params: unknown,
  options?: RuntimeCallOptions,
  retryRequestId?: string
): RuntimeCallOptions | undefined {
  if (create.selectedGitMemberIds === undefined) {
    return options
  }
  const selection = options?.requestSelection
  return {
    ...options,
    requestSelection: {
      ...selection,
      paramsForStatus(raw) {
        assertMemberSelectionSupported(
          readStatusCapabilities(raw),
          retryRequestId ? { requestId: retryRequestId } : undefined
        )
        return selection ? selection.paramsForStatus(raw) : params
      }
    }
  }
}
