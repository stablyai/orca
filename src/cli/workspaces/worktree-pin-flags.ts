import { WORKTREE_CREATE_PIN_RUNTIME_CAPABILITY } from '../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import type { RuntimeStatus } from '../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'

export async function getWorktreeCreatePinFlags(
  flags: ReadonlyMap<string, string | boolean>,
  client: RuntimeClient
): Promise<{ isPinned?: true }> {
  if (flags.get('pin') !== true) {
    return {}
  }
  const status = await client.call<RuntimeStatus>('status.get')
  if (!status.result.capabilities?.includes(WORKTREE_CREATE_PIN_RUNTIME_CAPABILITY)) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      'This Orca host cannot pin a worktree during creation. Update Orca on the execution host before using --pin.'
    )
  }
  return { isPinned: true }
}

export function getWorktreeSetPinFlags(flags: ReadonlyMap<string, string | boolean>): {
  isPinned?: boolean
} {
  const pin = flags.get('pin') === true
  const unpin = flags.get('unpin') === true
  if (pin && unpin) {
    throw new RuntimeClientError('invalid_argument', 'Choose either --pin or --unpin, not both.')
  }
  return pin || unpin ? { isPinned: pin } : {}
}
