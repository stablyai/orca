/**
 * #54432: how a project's host mark reads. A host Orca has not dialed this run is "not connected"
 * (muted), not down: red stays for a failed attempt or lost contact. Connect affordances still
 * read runtimeHostConnectionStateForEntry, which keeps calling such a host disconnected.
 */
import { runtimeHostContactFromSnapshot } from '../../../../../shared/remote-runtime/host-status/runtime-host-contact'
import type { RuntimeHostConnectionState } from '../../../../../shared/remote-runtime/host-status/runtime-host-connection-state'
import type { RuntimeEnvironmentStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import type { WslHostConnectionState } from '../../../../../shared/remote-runtime/wsl-hosts/wsl-host-types'

export type RuntimeHostMarkState = 'connected' | 'not-attempted' | 'connecting' | 'disconnected'

/** Never asked and never answered: no dial, no refusal, no lost transport, no last answer. */
export function isNeverAttemptedRuntimeHostEntry(
  entry: Pick<RuntimeEnvironmentStatus, 'snapshot' | 'status'> | null | undefined
): boolean {
  const snapshot = entry?.snapshot
  if (!snapshot) {
    return false
  }
  const contact = runtimeHostContactFromSnapshot(snapshot, entry?.status ?? null)
  return (
    contact.verdict === 'unverifiable' &&
    contact.reason === 'never-asked' &&
    contact.lastAnswer === null
  )
}

/** `wslState`: the WSL host's own status, for a project on a WSL host; undefined otherwise. */
export function runtimeHostMarkState(
  connection: RuntimeHostConnectionState,
  neverAttempted: boolean,
  wslState: WslHostConnectionState | undefined
): RuntimeHostMarkState {
  if (connection !== 'disconnected') {
    return 'connected'
  }
  // The launch connect (or any connect) publishes Connecting before its server answers.
  if (wslState === 'connecting' || wslState === 'reconnecting') {
    return 'connecting'
  }
  if (neverAttempted && wslState !== 'failed' && wslState !== 'unverifiable') {
    return 'not-attempted'
  }
  return 'disconnected'
}
