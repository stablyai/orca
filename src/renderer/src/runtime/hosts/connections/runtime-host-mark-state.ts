/**
 * #54432: how a project's host mark reads. A WSL host Orca has not dialed this run is "not
 * connected" (neutral), not down: red stays for a failed attempt or lost contact. Only the card's
 * mark reads this; Connect affordances keep runtimeHostConnectionStateForEntry, which still calls
 * such a host disconnected, and SSH and paired servers keep their marks.
 */
import { runtimeHostContactForEntry } from '../../../../../shared/remote-runtime/host-status/runtime-host-contact'
import type { RuntimeHostConnectionState } from '../../../../../shared/remote-runtime/host-status/runtime-host-connection-state'
import type { RuntimeEnvironmentStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import type { WslHostConnectionState } from '../../../../../shared/remote-runtime/wsl-hosts/wsl-host-types'

export type RuntimeHostMarkState =
  | 'connected'
  | 'connecting'
  | 'not-connected'
  // Its distro is confirmed stopped: focus never boots it, so Start (or Connect) does.
  | 'distro-stopped'
  | 'disconnected'

/** Never asked and never answered: no dial, no refusal, no lost transport, no last answer. */
export function isNeverAskedRuntimeHostEntry(
  entry: Pick<RuntimeEnvironmentStatus, 'snapshot' | 'status'> | null | undefined
): boolean {
  const contact = runtimeHostContactForEntry(entry)
  return (
    contact.verdict === 'unverifiable' &&
    contact.reason === 'never-asked' &&
    contact.lastAnswer === null
  )
}

/** `wsl`: the WSL host's own status, or null for a project that is not on a WSL host. */
export function runtimeHostMarkState(
  connection: RuntimeHostConnectionState,
  neverAsked: boolean,
  wsl: { state: WslHostConnectionState | undefined } | null
): RuntimeHostMarkState {
  if (connection !== 'disconnected') {
    return 'connected'
  }
  if (!wsl) {
    return 'disconnected'
  }
  // The launch connect (or any connect) publishes Connecting before its server answers.
  if (wsl.state === 'connecting' || wsl.state === 'reconnecting') {
    return 'connecting'
  }
  // Why always: main publishes this only for a confirmed stop, before or after a connect; it is no failure.
  if (wsl.state === 'distro-stopped') {
    return 'distro-stopped'
  }
  if (neverAsked && wsl.state !== 'failed' && wsl.state !== 'unverifiable') {
    return 'not-connected'
  }
  return 'disconnected'
}
