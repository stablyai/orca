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

/** Hosts without the capability ignore both fields and check out every repository. */
export function selectsProjectMembers(create: Record<string, unknown>): boolean {
  return create.selectedGitMemberIds !== undefined || create.memberBaseBranches !== undefined
}

export function memberResolutionError(
  error: unknown,
  flags: ReadonlyMap<string, string | boolean>,
  requestId?: string,
  operationId?: string
): unknown {
  if ((!flags.has('member') && !flags.has('member-base')) || (!requestId && !operationId)) {
    return error
  }
  const cause =
    error instanceof RuntimeClientError ? error.message : 'Could not resolve the project members.'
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
      'This host cannot replay a launch with --member or --member-base. Check the original execution host and keep the same --retry-launch ID.',
      { ...refusal, ...retry, launchOutcome: 'unknown' }
    )
  }
  throw new RuntimeClientError(
    'incompatible_runtime',
    retry
      ? 'This host cannot replay a create with --member or --member-base. The earlier create may have succeeded. Check worktree ps on the original host and keep the same --retry-request ID.'
      : 'Update Orca on the execution host before using --member or --member-base. This host cannot confirm repository selection.',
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
  if (!selectsProjectMembers(create)) {
    return options
  }
  const selection = options?.requestSelection
  return {
    ...options,
    requestSelection: {
      ...selection,
      ...(create.memberBaseBranches === undefined
        ? {}
        : {
            separateSocketRefusal:
              "worktree create --member-base can't go through a paired machine's WSL host. Nothing was sent; run it inside that WSL host."
          }),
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
