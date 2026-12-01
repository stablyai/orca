import type { DaemonEndpointIdentity } from './daemon-hello-protocol'
import type { DaemonRequest } from './daemon-rpc-contract'

// Why: a daemon outlives app updates and downgrades, and an app adopts a running daemon of its
// protocol from any bundle. Wire additions after v66 ship as hello capabilities, not a bump, so
// one daemon keeps serving every build that speaks its protocol.
export const DAEMON_CAPABILITY_BASELINE_PROTOCOL_VERSION = 66

/** Everything this bundle serves beyond the v66 wire. Never remove or redefine a shipped entry. */
export const DAEMON_CAPABILITIES = [
  // Uses the app's shell wrapper tree named in createOrAttach `shellWrapperRoot`.
  'appShellWrappers'
] as const satisfies readonly string[]

export type DaemonCapability = (typeof DAEMON_CAPABILITIES)[number]

/** Frozen: the request types every v66 daemon serves. A newer type is never added here; it goes in
 *  DAEMON_REQUEST_CAPABILITY with the capability that gates it. */
type BaselineDaemonRequestType =
  | 'probeProviderCwd'
  | 'spawnProvider'
  | 'relaySpawn'
  | 'relayAttach'
  | 'relayWrite'
  | 'relayAck'
  | 'relayAcks'
  | 'relayClose'
  | 'relayList'
  | 'relayDetach'
  | 'toolRelayFrontOpen'
  | 'toolRelayFrontServe'
  | 'toolRelayFrontRevoke'
  | 'startHistorySeedTransfer'
  | 'appendHistorySeedTransfer'
  | 'finishHistorySeedTransfer'
  | 'abortHistorySeedTransfer'
  | 'createOrAttach'
  | 'cancelCreateOrAttach'
  | 'closeStartupQueryAuthority'
  | 'setColorQueryReplyColors'
  | 'write'
  | 'resize'
  | 'pausePty'
  | 'resumePty'
  | 'setSessionBackground'
  | 'kill'
  | 'signal'
  | 'detach'
  | 'getCwd'
  | 'getForegroundProcess'
  | 'inspectProcess'
  | 'confirmForegroundProcess'
  | 'confirmShellForeground'
  | 'setLaunchNote'
  | 'clearScrollback'
  | 'resetInputModes'
  | 'reportFocusLost'
  | 'requestRepaint'
  | 'listSessions'
  | 'shutdownIfIdle'
  | 'getSnapshot'
  | 'getSize'
  | 'takePendingOutput'
  | 'ping'
  | 'systemResolverHealth'
  | 'fullDiskAccessStatus'
  | 'ptySpawnHealth'
  | 'asyncIoHealth'
  | 'shutdown'

type CapabilityGatedRequestType = Exclude<DaemonRequest['type'], BaselineDaemonRequestType>

/** A request type added to the wire fails typecheck until it names the capability that gates it. */
export const DAEMON_REQUEST_CAPABILITY: Readonly<
  Record<CapabilityGatedRequestType, DaemonCapability>
> = {}

/** Whether the daemon behind this hello identity serves an addition past the v66 wire. */
export function daemonServes(
  identity: Pick<DaemonEndpointIdentity, 'capabilities'> | null,
  capability: DaemonCapability
): boolean {
  return identity?.capabilities?.includes(capability) === true
}

/** Keeps only names: a daemon's list is data from another build. */
export function readDaemonCapabilities(value: unknown): readonly string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === 'string')
    : []
}
