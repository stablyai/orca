import { isTailscaleEndpoint } from '../../../../src/shared/remote-runtime/remote-runtime-tailscale-hint'
import {
  DECISIVE_PROBE_TIMEOUT_MS,
  LAN_RESUME_PROBE_TIMEOUT_MS,
  type RpcSessionIdentity,
  type RpcSessionLivenessWatchdog
} from './rpc-session-liveness-watchdog'
import type { ConnectionState, ForegroundNudgeReason } from '../connection/connection-state'

// Replace dials predating revival, but coalesce back-to-back foreground and network-change nudges.
const STALE_DIAL_AGE_MS = 2_000
export const NETWORK_FOLLOW_UP_STALE_DIAL_AGE_MS = 2 * STALE_DIAL_AGE_MS

// RN may retain CONNECTING across suspension without a close event; waiting out that dial delays recovery on a dead path.
export function isStaleForegroundDial(
  state: ConnectionState,
  dialAgeMs: number,
  followUp = false
): boolean {
  if (followUp) {
    // An open WebSocket already proved the path works. Let its handshake deadline own recovery.
    return state === 'connecting' && dialAgeMs >= NETWORK_FOLLOW_UP_STALE_DIAL_AGE_MS
  }
  return (state === 'connecting' || state === 'handshaking') && dialAgeMs >= STALE_DIAL_AGE_MS
}

// Tailscale sockets survive Wi-Fi/cellular roams and direct<->DERP switches, which can pause traffic past one 4s window.
const TAILNET_NETWORK_CHANGE_PROBE_LIMIT = 2

export function probeForegroundDirectSession(
  liveness: RpcSessionLivenessWatchdog,
  session: RpcSessionIdentity,
  endpoint: string,
  reason: ForegroundNudgeReason
): void {
  const tailnet = isTailscaleEndpoint(endpoint)
  if (reason === 'app-resume') {
    liveness.probeAfterBackground(
      session,
      tailnet ? DECISIVE_PROBE_TIMEOUT_MS : LAN_RESUME_PROBE_TIMEOUT_MS
    )
    return
  }
  const networkChange = reason === 'network-change'
  liveness.probeNow(
    session,
    networkChange ? DECISIVE_PROBE_TIMEOUT_MS : null,
    networkChange && tailnet ? TAILNET_NETWORK_CHANGE_PROBE_LIMIT : 1
  )
}
