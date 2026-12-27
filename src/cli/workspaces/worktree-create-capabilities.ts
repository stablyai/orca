import {
  WORKTREE_CREATE_MEMBER_SELECTION_RUNTIME_CAPABILITY,
  WORKTREE_CREATE_MEMBER_BRANCHES_RUNTIME_CAPABILITY
} from '#shared/remote-runtime/protocol/worktree-runtime-capabilities'
import { RuntimeClientError, type RuntimeCallOptions } from '../runtime/connection/types'

export const MEMBER_BRANCH_RELAY_REFUSAL =
  'Run --member-branch inside the WSL host or connect to it directly. A paired computer cannot verify branch support on the connection that creates the workspace.'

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
  if ((!flags.has('member') && !flags.has('member-branch')) || (!requestId && !operationId)) {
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

export function assertMemberSelectionSupported(
  capabilities: readonly string[] | null,
  retry?: { operationId: string } | { requestId: string },
  withBranches = false
): void {
  const requires = withBranches
    ? WORKTREE_CREATE_MEMBER_BRANCHES_RUNTIME_CAPABILITY
    : WORKTREE_CREATE_MEMBER_SELECTION_RUNTIME_CAPABILITY
  if (capabilities?.includes(requires)) {
    return
  }
  const refusal = { requestSent: false, requires }
  const flag = withBranches ? '--member-branch' : '--member'
  // Refusing this retry says nothing about what happened on the original host.
  if (retry && 'operationId' in retry) {
    throw new RuntimeClientError(
      'agent_session_operation_unknown',
      `This host cannot replay a launch with ${flag}. Check the original execution host and keep the same --retry-launch ID.`,
      { ...refusal, ...retry, launchOutcome: 'unknown' }
    )
  }
  throw new RuntimeClientError(
    'incompatible_runtime',
    retry
      ? `This host cannot replay a create with ${flag}. The earlier create may have succeeded. Check worktree ps on the original host and keep the same --retry-request ID.`
      : `Update Orca on the execution host before using ${flag}. This host cannot confirm ${withBranches ? 'branch reuse' : 'repository selection'}.`,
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
  if (create.selectedGitMemberIds === undefined && create.memberBranches === undefined) {
    return options
  }
  const selection = options?.requestSelection
  return {
    ...options,
    requestSelection: {
      ...selection,
      ...(create.memberBranches === undefined
        ? {}
        : { separateSocketRefusal: MEMBER_BRANCH_RELAY_REFUSAL }),
      paramsForStatus(raw) {
        assertMemberSelectionSupported(
          readStatusCapabilities(raw),
          retryRequestId ? { requestId: retryRequestId } : undefined,
          create.memberBranches !== undefined
        )
        return selection ? selection.paramsForStatus(raw) : params
      }
    }
  }
}
