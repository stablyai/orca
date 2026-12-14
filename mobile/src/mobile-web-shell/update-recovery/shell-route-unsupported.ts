import { CHECKING, gateState, gateVerdict, OFFLINE } from '../host-gates/mobile-web-shell-gates'
import type {
  MobileWebShellGates,
  MobileWebShellSession,
  MobileWebShellSessionEffect,
  MobileWebShellStep
} from '../session/mobile-web-shell-session-contract'
import { step } from '../session/mobile-web-shell-session-step'
import { CLEAR_RETRY_FLAGS } from './shell-failure-recovery'

type StartFlow = (
  session: MobileWebShellSession,
  gates: MobileWebShellGates,
  patch?: Partial<MobileWebShellSession>,
  before?: readonly MobileWebShellSessionEffect[]
) => MobileWebShellStep

export const ROUTE_UNSUPPORTED_WALL = {
  kind: 'wall',
  verdict: { kind: 'blocked', reason: 'page-route-unlisted' }
} as const

export function reduceDownloadDeferred(session: MobileWebShellSession): MobileWebShellStep {
  return session.state.kind === 'activating' || session.state.kind === 'fetching'
    ? step(session, {
        ...CLEAR_RETRY_FLAGS,
        state: { kind: 'wall', verdict: { kind: 'blocked', reason: 'bundle-swap-deferred' } }
      })
    : step(session, {})
}

/** Walls that can clear once the desktop updates or mounted readers release an older build. */
export function isRecheckableWall(session: MobileWebShellSession): boolean {
  return (
    session.state.kind === 'wall' &&
    (session.unsupportedBuildId !== null || session.state.verdict.reason === 'bundle-swap-deferred')
  )
}

/** Recheck the host manifest after a recheckable wall once the host reconnects. */
export function shouldRecheckUnsupportedWall(
  session: MobileWebShellSession,
  nextGates: MobileWebShellGates
): boolean {
  return (
    isRecheckableWall(session) &&
    session.gates !== null &&
    gateVerdict(session.gates).kind !== 'open' &&
    gateVerdict(nextGates).kind === 'open'
  )
}

/** Handles a page whose build cannot serve this route's params (e.g. relayed group rooms on an older bundle). */
export function reduceRouteUnsupported(
  session: MobileWebShellSession,
  startFlow: StartFlow
): MobileWebShellStep {
  if (session.state.kind !== 'ready') {
    return step(session, {})
  }
  const buildId = session.state.buildId
  const gates = session.gates
  if (gates === null) {
    return step(session, {
      ...CLEAR_RETRY_FLAGS,
      manifestFirst: true,
      unsupportedBuildId: buildId,
      state: CHECKING,
      flow: session.flow + 1
    })
  }
  const verdict = gateVerdict(gates)
  if (verdict.kind === 'open') {
    // Only wall after confirming the host still serves this build; a stale cache rechecks the manifest first.
    if (session.confirmedHostBuildId === buildId || session.verifiedDownloadBuildId === buildId) {
      return step(session, {
        ...CLEAR_RETRY_FLAGS,
        unsupportedBuildId: buildId,
        state: ROUTE_UNSUPPORTED_WALL,
        flow: session.flow + 1
      })
    }
    return startFlow(session, gates, { manifestFirst: true, unsupportedBuildId: buildId })
  }
  const gated = gateState(verdict, session.retriedOnce)
  if (gated !== null) {
    return step(session, {
      ...CLEAR_RETRY_FLAGS,
      unsupportedBuildId: buildId,
      state: gated,
      flow: session.flow + 1
    })
  }
  const settledOffline = verdict.kind === 'offline' && gates.retrying !== true
  return step(session, {
    ...CLEAR_RETRY_FLAGS,
    manifestFirst: true,
    unsupportedBuildId: buildId,
    state: settledOffline ? OFFLINE : CHECKING,
    flow: session.flow + 1
  })
}
