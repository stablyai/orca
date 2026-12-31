import type { DaemonPidOwner } from '../endpoint/identity/daemon-endpoint-incarnation'
import type { DaemonEndpointIdentity } from '../protocol/daemon-hello-protocol'
import { DaemonEndpointOwnershipError } from './daemon-endpoint-adoption'

/** The daemon the last start kept because it never answered and may still run work. */
let silentDaemon: DaemonEndpointIdentity | null = null

export function noteSilentDaemonKept({ pid, startedAtMs, launchNonce }: DaemonPidOwner): void {
  silentDaemon = launchNonce && startedAtMs !== null ? { pid, startedAtMs, launchNonce } : null
}

export function clearSilentDaemon(): void {
  silentDaemon = null
}

export const getSilentDaemon = (): DaemonEndpointIdentity | null => silentDaemon

/** It answered, so the confirmation given while it was silent no longer covers it. */
export class SilentDaemonAnsweredError extends DaemonEndpointOwnershipError {}
