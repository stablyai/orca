import { evaluateMobileWebBundleCompat } from '../../transport/web-bundle/mobile-web-bundle-compat'
import type {
  CachedGeneration,
  MobileWebShellGates,
  MobileWebShellManifestFacts,
  MobileWebShellSession,
  MobileWebShellSessionEffect,
  MobileWebShellSessionEvent,
  MobileWebShellStep
} from './mobile-web-shell-session-contract'
import { onDownloadFailed } from '../update-recovery/mobile-web-shell-download-failure'
import {
  onActivated,
  onResumeEvent,
  onDocumentGates,
  onUpdateFailed,
  onUpdateManifest,
  showsDocument
} from './mobile-web-shell-shown-document'
import {
  awaitsGates,
  cachedGenerationWall,
  CHECKING,
  OFFLINE,
  gateKey,
  gateState,
  gateVerdict,
  ROUTE_UNAVAILABLE,
  shellRunsGeneration
} from '../host-gates/mobile-web-shell-gates'
import { pageRouteRefusalVerdict, routeViewOf, sameRouteView } from '../routing/page-route-policy'
import { pageDocumentStatePatch } from '../page-document/page-document-state'
import {
  openByOwnRoutes,
  openCached,
  rendersRoute
} from '../update-recovery/mobile-web-shell-cached-generation'
import { createMobileWebShellSession, step } from './mobile-web-shell-session-step'
import { reducePageDocumentLifecycle } from '../page-document/page-document-lifecycle'
import {
  CLEAR_RETRY_FLAGS,
  reduceRetryPressed,
  reduceShellFailed,
  resolveManifestOpen,
  type RefetchAfterDelete
} from '../update-recovery/shell-failure-recovery'
import {
  reduceDownloadDeferred,
  reduceRouteUnsupported,
  ROUTE_UNSUPPORTED_WALL,
  shouldRecheckUnsupportedWall
} from '../update-recovery/shell-route-unsupported'

export { createMobileWebShellSession }

// Route initial entry, retry and recovery through the same gates; run before-effects even when gates close so suspect cache still gets deleted.
function startFlow(
  session: MobileWebShellSession,
  gates: MobileWebShellGates,
  patch: Partial<MobileWebShellSession> = {},
  before: readonly MobileWebShellSessionEffect[] = []
): MobileWebShellStep {
  // Advance flow so replaced work and duplicate mid-check status refetches cannot land here.
  const base = {
    updateNotice: null,
    requestedBuildId: null,
    requestedCompat: null,
    confirmedHostBuildId: null,
    verdicted: false,
    ...patch,
    gates,
    flow: session.flow + 1
  }
  const gated = gateState(gateVerdict(gates), patch.retriedOnce ?? session.retriedOnce)
  // A computer that serves no page can still be drawn by the app's own, which only the cache read finds.
  if (gated !== null && gated.kind !== 'wall') {
    return step(session, { ...base, state: gated }, before)
  }
  // Every other verdict reads cache: cached bytes may render before the host answers, and only talking waits for it.
  return step(session, { ...base, state: CHECKING }, [...before, { kind: 'open-cache' }])
}

function onCacheRead(
  session: MobileWebShellSession,
  generation: CachedGeneration | null,
  refreshRequested = false
): MobileWebShellStep {
  const gates = session.gates
  if (gates === null) {
    return step(session, { cached: generation })
  }
  const manifestFirst = session.manifestFirst || refreshRequested
  // Only this read honors Try again / Reconnect's ask-first; keep it armed while read-manifest is in flight so a gate restart still checks first.
  const patch = { cached: generation, manifestFirst: false }
  const verdict = gateVerdict(gates, generation?.compat)
  if (verdict.kind === 'wall') {
    return step(session, { ...patch, state: { kind: 'wall', verdict: verdict.verdict } })
  }
  if (verdict.kind === 'open') {
    // A reachable host judges cache before it shows; bytes outside its window or routes let the manifest decide, as without cache.
    if (
      generation !== null &&
      !manifestFirst &&
      generation.buildId !== session.unsupportedBuildId &&
      shellRunsGeneration(generation.compat) &&
      cachedGenerationWall(verdict, gates, generation.compat) === null
    ) {
      const opened = openByOwnRoutes(session, generation, { unclaimed: CHECKING, patch })
      if (opened.session.state.kind === 'activating') {
        return opened
      }
    }
    return step(session, { cached: generation, manifestFirst, state: CHECKING }, [
      { kind: 'read-manifest' }
    ])
  }
  if (
    generation === null ||
    generation.buildId === session.unsupportedBuildId ||
    !shellRunsGeneration(generation.compat)
  ) {
    // Nothing to show yet: offline says so unless the dial is still retrying; dialling and pending wait for the host.
    const settledOffline = verdict.kind === 'offline' && gates.retrying !== true
    return step(session, { ...patch, ...(settledOffline ? { state: OFFLINE } : {}) })
  }
  // Wait out an active reconnect dial before opening stale cache; settling offline still falls back below.
  if (
    manifestFirst &&
    (verdict.kind === 'dialling' ||
      verdict.kind === 'pending' ||
      (verdict.kind === 'offline' && gates.retrying === true))
  ) {
    return step(session, { cached: generation, manifestFirst: true })
  }
  // Render before the verdict: the bridge holds every desktop-bound frame until this connection's status opens it.
  // An absent route offline means offline, not evidence the unreachable desktop is outdated.
  return openByOwnRoutes(session, generation, {
    unclaimed: verdict.kind === 'offline' ? OFFLINE : CHECKING,
    patch: { ...patch, ...CLEAR_RETRY_FLAGS }
  })
}

function onManifestRead(
  session: MobileWebShellSession,
  manifest: MobileWebShellManifestFacts
): MobileWebShellStep {
  const gates = session.gates
  if (gates === null) {
    return step(session, {})
  }
  if (showsDocument(session.state)) {
    return onUpdateManifest(session, gates, manifest)
  }
  // Check version/schema before routes because incompatible manifests cannot reliably describe a screen.
  const verdict = evaluateMobileWebBundleCompat({
    hostCapabilities: gates.hostCapabilities,
    hostStatus: gates.hostStatus,
    manifest
  })
  if (verdict.kind === 'blocked') {
    return step(session, { ...CLEAR_RETRY_FLAGS, state: { kind: 'wall', verdict } })
  }
  const view = {
    ...routeViewOf(manifest.routes, session.routePathname, session.wide),
    routes: manifest.routes
  }
  if (!rendersRoute(view.pageRoutes, session.routePathname)) {
    // Keep route facts so a later layout flip can restart a newly servable screen.
    // An unlisted catch-all route may be a stale link, but one the host lists and this shell cannot grant means this app is behind.
    const refusal = pageRouteRefusalVerdict(manifest.routes, session.routePathname, session.wide)
    const state =
      refusal !== null && (session.appNamesRoute || refusal.reason === 'page-route-grant-missing')
        ? ({ kind: 'wall', verdict: refusal } as const)
        : ROUTE_UNAVAILABLE
    return step(session, { ...view, ...CLEAR_RETRY_FLAGS, state })
  }
  if (session.unsupportedBuildId === manifest.buildId) {
    return step(session, {
      ...view,
      ...CLEAR_RETRY_FLAGS,
      confirmedHostBuildId: manifest.buildId,
      state: ROUTE_UNSUPPORTED_WALL
    })
  }
  return resolveManifestOpen(session, manifest, view, openCached)
}

// Reenter gates after failure: ready may hold unreadable reconnect status, which must not become a bundle-unavailable wall.
const refetchAfterDelete: RefetchAfterDelete = (session, gates, buildId) =>
  startFlow(
    session,
    gates,
    { retriedOnce: true, repairedGenerationBuildId: buildId, cached: null, ...CLEAR_RETRY_FLAGS },
    [{ kind: 'delete-cache' }]
  )

function onLayoutChanged(session: MobileWebShellSession, wide: boolean): MobileWebShellStep {
  if (session.state.kind === 'failed' && session.state.reason === 'host-profile-unreadable') {
    return step(session, { wide })
  }
  const view = routeViewOf(session.routes, session.routePathname, wide)
  if (session.gates === null || sameRouteView(view, session)) {
    return step(session, { wide })
  }
  // Preserve flow so startFlow advances beyond in-flight results, and keep verifiedDownloadBuildId and repairedGenerationBuildId so rotation cannot grant another redownload.
  const fresh = {
    ...createMobileWebShellSession(session.routePathname, wide, session.appNamesRoute),
    verifiedDownloadBuildId: session.verifiedDownloadBuildId,
    repairedGenerationBuildId: session.repairedGenerationBuildId,
    unsupportedBuildId: session.unsupportedBuildId,
    flow: session.flow
  }
  return startFlow(fresh, session.gates)
}

// Keep transitions pure; the runner may drop abandoned results, while this flow guard rejects late results it reports.
export function reduceMobileWebShellSession(
  session: MobileWebShellSession,
  event: MobileWebShellSessionEvent
): MobileWebShellStep {
  if ('flow' in event && event.flow !== session.flow) {
    return step(session, {})
  }
  switch (event.type) {
    case 'gates-changed':
      if (awaitsGates(session.state)) {
        return session.gates === null || gateKey(session.gates) !== gateKey(event.gates)
          ? startFlow(session, event.gates)
          : step(session, { gates: event.gates })
      }
      if (shouldRecheckUnsupportedWall(session, event.gates)) {
        return startFlow(session, event.gates, { manifestFirst: true })
      }
      return session.state.kind === 'ready'
        ? onDocumentGates(session, event.gates, session.state.compat, startFlow)
        : step(session, { gates: event.gates })
    case 'cache-read':
      return onCacheRead(session, event.generation, event.manifestFirst === true)
    case 'manifest-read':
      return onManifestRead(session, event.manifest)
    case 'fetch-progress':
      return session.state.kind === 'fetching'
        ? step(session, {
            state: {
              kind: 'fetching',
              completedAssets: event.completedAssets,
              totalAssets: event.totalAssets,
              receivedBytes: event.receivedBytes,
              totalBytes: event.totalBytes
            }
          })
        : step(session, {})
    case 'download-staged':
      return session.state.kind === 'fetching'
        ? step(session, { state: { kind: 'activating', source: 'download' } })
        : step(session, {})
    case 'download-deferred':
      return reduceDownloadDeferred(session)
    case 'activated':
      return onActivated(session, event, startFlow)
    case 'download-failed':
      return showsDocument(session.state)
        ? onUpdateFailed(session, event.cause)
        : onDownloadFailed(session, event.cause)
    case 'shell-failed':
      return reduceShellFailed(session, event.reason, refetchAfterDelete, {
        reclaimed: event.reclaimed === true,
        detail: event.detail
      })
    case 'remounted':
    case 'document-started':
    case 'document-loaded':
    case 'page-ready-deadline':
    case 'document-load-deadline':
      return reducePageDocumentLifecycle(session, event, (failed, detailKind) =>
        reduceShellFailed(failed, 'document-load-failed', refetchAfterDelete, { detailKind })
      )
    case 'page-ready':
      return step(
        session,
        pageDocumentStatePatch(session, event),
        session.state.kind === 'ready' ? [{ kind: 'cancel-deadlines' }] : []
      )
    case 'page-painted':
      // A painted remount refills the renderer-loss budget; only a loss before paint walls.
      // The page-failure budget stays spent: a page that paints and then faults would otherwise remount forever.
      return step(
        session,
        session.state.kind === 'ready'
          ? {
              ...pageDocumentStatePatch(session, event),
              remountedOnce: false,
              reclaimedOnce: false,
              sameBuildReopened: false
            }
          : {}
      )
    case 'page-back-claim':
      return step(session, pageDocumentStatePatch(session, event))
    case 'layout-changed':
      return onLayoutChanged(session, event.wide)
    case 'app-resumed':
    case 'update-swap':
      return onResumeEvent(session, event.type, startFlow)
    case 'retry-pressed':
      return reduceRetryPressed(session, startFlow)
    case 'route-unsupported':
      return reduceRouteUnsupported(session, startFlow)
  }
}
