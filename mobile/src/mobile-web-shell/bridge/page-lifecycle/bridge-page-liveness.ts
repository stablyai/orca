/**
 * Foreground liveness handshake between the native shell and an established hosted page document:
 * - Page -> shell (`ready.livenessAckFrames: true`): opts into foreground liveness probes. Legacy
 *   cached bundles omit this flag and never receive probes or arm the foreground watchdog.
 * - Shell -> page (`livenessProbe` frame `{ sessionId, probeId }`): asks the live document to prove
 *   its JS event loop and bridge port still respond after foreground return.
 * - Page -> shell (`livenessAck` notify `{ probeId }`): immediate local bridge reply (distinct from
 *   `swapSafe`, which gates update reloads rather than paint or liveness, and independent of RPC
 *   network connectivity).
 */
export const BRIDGE_LIVENESS_PROBE_FRAME = 'livenessProbe' as const
export const BRIDGE_LIVENESS_ACK_NOTIFY = 'livenessAck' as const
export const BRIDGE_FOREGROUND_LIVENESS_GRACE_MS = 4_000
