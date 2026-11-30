import type {
  MobileWebShellSession,
  MobileWebShellStep
} from '../session/mobile-web-shell-session-contract'
import {
  readFailureSide,
  type MobileWebShellUpdateFailureCause
} from './mobile-web-shell-update-failure'
import { updateFailureRecordEffect } from './mobile-web-shell-update-failure-outcome'
import { cachedGenerationWall, gateState, gateVerdict } from '../host-gates/mobile-web-shell-gates'
import { openByOwnRoutes } from './mobile-web-shell-cached-generation'
import { step } from '../session/mobile-web-shell-session-step'
import { withFailureNotice } from '../session/mobile-web-shell-update-check'

// Record the resulting decision once for Troubleshoot; release builds forward no console logs.
export function onDownloadFailed(
  session: MobileWebShellSession,
  cause: MobileWebShellUpdateFailureCause
): MobileWebShellStep {
  const decided = decideDownloadFailed(session, cause)
  return {
    ...decided,
    effects: [...decided.effects, updateFailureRecordEffect(session, cause, decided.session.state)]
  }
}

// Fall back to intact cached bytes under their own routes, checking compatibility when the host remains reachable.
// Name only bundle refusals: link loss cannot establish an update existed; absent cache still gets download failure.
function decideDownloadFailed(
  session: MobileWebShellSession,
  cause: MobileWebShellUpdateFailureCause
): MobileWebShellStep {
  const cached = session.cached
  const gates = session.gates
  if (cached === null || gates === null) {
    return step(session, {
      state: { kind: 'failed', reason: 'download-failed', retriedOnce: session.retriedOnce }
    })
  }
  // Read current gates because they can change while fetching without restarting the flow.
  const verdict = gateVerdict(gates)
  const gated = gateState(verdict, session.retriedOnce)
  if (gated !== null) {
    return step(session, { state: gated })
  }
  return openByOwnRoutes(session, cached, {
    // Missing cached routes remain a retryable download failure after the new manifest claimed them or never arrived.
    unclaimed: { kind: 'failed', reason: 'download-failed', retriedOnce: session.retriedOnce },
    // A bundle refusal starts an episode; link loss proves nothing, so it leaves any episode as it was.
    served: readFailureSide(cause.reason) === 'bundle' ? withFailureNotice(session) : {},
    wall: cachedGenerationWall(verdict, gates, cached.compat)
  })
}
