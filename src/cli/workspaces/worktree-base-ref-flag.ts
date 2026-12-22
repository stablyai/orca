import {
  WORKTREE_BASE_REF_CHECK_RUNTIME_CAPABILITY,
  WORKTREE_BASE_REF_CLEAR_RUNTIME_CAPABILITY
} from '../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import type { RuntimeStatus } from '../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { getPresentNonBlankStringFlag } from '../arguments/flags'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'

/** Null clears the worktree's own base ref; undefined leaves it alone. */
export function getWorktreeBaseRefFlag(
  flags: Map<string, string | boolean>
): string | null | undefined {
  const baseRef = getPresentNonBlankStringFlag(flags, 'base-ref')
  if (flags.get('no-base-ref') !== true) {
    return baseRef
  }
  if (baseRef !== undefined) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Choose either --base-ref or --no-base-ref, not both.'
    )
  }
  return null
}

/** Refuses before any write: an older Orca saves any text as a base ref and ignores a clear. */
export async function resolveSetBaseRefFields(
  client: RuntimeClient,
  baseRef: string | null | undefined
): Promise<{ baseRef?: string | null; checkBaseRef?: true }> {
  if (baseRef === undefined) {
    return {}
  }
  const required =
    baseRef === null
      ? WORKTREE_BASE_REF_CLEAR_RUNTIME_CAPABILITY
      : WORKTREE_BASE_REF_CHECK_RUNTIME_CAPABILITY
  const status = await client.call<RuntimeStatus>('status.get')
  if (!status.result.capabilities?.includes(required)) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      'Update Orca on the computer that owns this worktree to change its base ref. Nothing was changed.'
    )
  }
  return { baseRef, checkBaseRef: true }
}
