import { WORKTREE_CREATE_MEMBER_SELECTION_RUNTIME_CAPABILITY } from '../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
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

export function assertMemberSelectionSupported(capabilities: readonly string[] | null): void {
  if (!capabilities?.includes(WORKTREE_CREATE_MEMBER_SELECTION_RUNTIME_CAPABILITY)) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      'Update Orca on the execution host before using --member. This host cannot confirm repository selection.',
      {
        effectsApplied: false,
        requestSent: false,
        requires: WORKTREE_CREATE_MEMBER_SELECTION_RUNTIME_CAPABILITY
      }
    )
  }
}

/** Check the same connection that will dispatch the create, including agent starts and replays. */
export function withMemberSelectionCheck(
  create: Record<string, unknown>,
  params: unknown,
  options?: RuntimeCallOptions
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
        assertMemberSelectionSupported(readStatusCapabilities(raw))
        return selection ? selection.paramsForStatus(raw) : params
      }
    }
  }
}
