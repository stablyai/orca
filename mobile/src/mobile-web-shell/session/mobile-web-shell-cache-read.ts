import type {
  MobileWebShellSession,
  MobileWebShellSessionEvent,
  MobileWebShellStep
} from './mobile-web-shell-session-contract'
import {
  cachedGenerationWall,
  CHECKING,
  gateVerdict,
  OFFLINE,
  shellRunsGeneration
} from '../host-gates/mobile-web-shell-gates'
import { openByOwnRoutes } from '../update-recovery/mobile-web-shell-cached-generation'
import { step } from './mobile-web-shell-session-step'

// Hold, replace or settle a failed deferred commit from what this resolved read proved; an unresolved read proves nothing.
function cacheReadIncident(
  session: MobileWebShellSession,
  event: Extract<MobileWebShellSessionEvent, { type: 'cache-read' }>
): MobileWebShellStep {
  if (event.resolution === 'unresolved') {
    return step(session, {})
  }
  const incident = event.incident
  if (incident === null) {
    return step(session, { commitIncident: null })
  }
  // No saved page can open, so there is no last working version to claim.
  return incident.cachedBuildId === null
    ? step(session, { commitIncident: null }, [{ kind: 'ack-commit-incident', id: incident.id }])
    : step(session, { commitIncident: incident })
}

export function onCacheRead(
  read: MobileWebShellSession,
  event: Extract<MobileWebShellSessionEvent, { type: 'cache-read' }>
): MobileWebShellStep {
  const held = cacheReadIncident(read, event)
  const opened = onCachedGeneration(held.session, event.generation)
  return { session: opened.session, effects: [...held.effects, ...opened.effects] }
}

function onCachedGeneration(
  session: MobileWebShellSession,
  generation: MobileWebShellSession['cached']
): MobileWebShellStep {
  const gates = session.gates
  if (gates === null) {
    return step(session, { cached: generation })
  }
  // Only this read honors Try again's ask-first; a later flow opens cache as usual.
  const patch = { cached: generation, manifestFirst: false }
  const verdict = gateVerdict(gates)
  if (verdict.kind === 'open') {
    // A reachable host judges cache before it shows; bytes outside its window or routes let the manifest decide, as without cache.
    if (
      generation !== null &&
      !session.manifestFirst &&
      shellRunsGeneration(generation.compat) &&
      cachedGenerationWall(verdict, gates, generation.compat) === null
    ) {
      const opened = openByOwnRoutes(session, generation, { unclaimed: CHECKING, patch })
      if (opened.session.state.kind === 'activating') {
        return opened
      }
    }
    return step(session, { ...patch, state: CHECKING }, [{ kind: 'read-manifest' }])
  }
  if (generation === null || !shellRunsGeneration(generation.compat)) {
    // Nothing to show yet: offline says so unless the dial is still retrying; dialling and pending wait for the host.
    const settledOffline = verdict.kind === 'offline' && gates.retrying !== true
    return step(session, { ...patch, ...(settledOffline ? { state: OFFLINE } : {}) })
  }
  // Render before the verdict: the bridge holds every desktop-bound frame until this connection's status opens it.
  // An absent route offline means offline, not evidence the unreachable desktop is outdated.
  return openByOwnRoutes(session, generation, {
    unclaimed: verdict.kind === 'offline' ? OFFLINE : CHECKING,
    patch
  })
}
