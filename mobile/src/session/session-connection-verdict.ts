import {
  classifyConnection,
  isConnectionDialing,
  isConnectionOutage,
  verdictDisplayLabel,
  type ConnectionVerdict
} from '../transport/connection/connection-health'
import type { ConnectionState } from '../transport/connection/connection-state'
import { mobileSessionStatusLabel } from '../transport/connection/mobile-session-connection-copy'
import type { Translate } from '../i18n/mobile-i18n'
import type { MobileConnectionPath } from '../transport/connection/stable-logical-rpc-client'
import type { RelayHostReachability } from '../transport/relay/relay-host-reachability'

type SessionConnectionVerdictInputs = {
  state: ConnectionState
  reconnectAttempts: number
  lastConnectedAt: number | null
  endpoint: string | null
  hostName: string | null
  // The host screen's relay inputs, so the session header gives the same verdict for the same host.
  pendingPath: MobileConnectionPath | null
  pairingRejected: boolean
  relayHostReachability: RelayHostReachability
  nowMs?: number
}

// The retry count includes Relay failures, so without relay evidence a Tailscale-pinned host
// would read "check Tailscale" while Relay is being dialed or has named the real cause.
export function sessionConnectionVerdict(
  inputs: SessionConnectionVerdictInputs,
  t: Translate
): ConnectionVerdict {
  const { hostName, ...rest } = inputs
  return classifyConnection({ ...rest, hostName: hostName ?? undefined }, t)
}

/** Verdicts the header shows at once, as the host header does: an outage or a refused pairing. */
export function isSessionErrorVerdict(verdict: ConnectionVerdict): boolean {
  return isConnectionOutage(verdict) || verdict.kind === 'auth-failed'
}

/** Whether the header and composer offer a redial: for a link that is down and that a redial can heal. */
export function sessionRetryAvailable(
  verdict: ConnectionVerdict,
  /** The paired computer's calmed state; a server behind it is never dialed from here. */
  presentedPairedState: ConnectionState
): boolean {
  if (isConnectionOutage(verdict)) {
    // A refused pairing or Relay credential needs a re-pair, which no redial gives.
    return verdict.relay !== 'credential-refused'
  }
  // A link that stopped dialing comes back only when asked.
  return verdict.kind === 'normal' && !verdict.dialing && presentedPairedState === 'disconnected'
}

/** The header's status line, or null while it shows the connected place label instead. */
type SessionStatusLine = { label: string; withRetrySuffix: boolean } | null

export function sessionStatusLine(args: {
  verdict: ConnectionVerdict
  /** The calmed state: a short self-healing drop still reads connected. */
  presentedConnState: ConnectionState
  pendingPath: MobileConnectionPath | null
  /** sessionRetryAvailable, so the suffix appears exactly when the line is a retry button. */
  retryShown: boolean
  t: Translate
}): SessionStatusLine {
  const { verdict } = args
  // Why: errors skip the calm window, like the host header; a short drop never produces one.
  if (verdict.kind === 'auth-failed') {
    // Short enough for the header; the banner under it has the way on.
    return { label: mobileSessionStatusLabel('auth-failed', args.t), withRetrySuffix: false }
  }
  if (isSessionErrorVerdict(verdict)) {
    return { label: verdictDisplayLabel(verdict, args.t), withRetrySuffix: args.retryShown }
  }
  if (args.presentedConnState === 'connected') {
    return null
  }
  if (args.pendingPath === 'relay' && isConnectionDialing(verdict)) {
    return { label: verdict.label, withRetrySuffix: false }
  }
  return {
    label: mobileSessionStatusLabel(args.presentedConnState, args.t),
    withRetrySuffix: args.retryShown
  }
}

/** A chat's state in a word or two, for its header; the card above its message box says the rest. */
export function sessionChatStatusWord(
  verdict: ConnectionVerdict,
  presentedConnState: ConnectionState,
  t: Translate
): string {
  if (verdict.kind === 'auth-failed') {
    return t('session.header.notPaired', 'Not paired')
  }
  return isConnectionOutage(verdict)
    ? t('agents.sections.offline', 'Offline')
    : mobileSessionStatusLabel(presentedConnState, t)
}

/** The header dot: the calmed state with no verdict during a hidden drop, else the verdict's severity. */
export function sessionStatusDot(args: {
  verdict: ConnectionVerdict
  connState: ConnectionState
  presentedConnState: ConnectionState
}): { state: ConnectionState; verdict?: ConnectionVerdict } {
  const calmed = args.presentedConnState !== args.connState && !isSessionErrorVerdict(args.verdict)
  return calmed
    ? { state: args.presentedConnState }
    : { state: args.connState, verdict: args.verdict }
}
