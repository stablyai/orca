import { evaluateMobileWebBundleCompat } from '../../transport/web-bundle/mobile-web-bundle-compat'
import type {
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
  CHECKING,
  gateKey,
  gateState,
  gateVerdict,
  ROUTE_UNAVAILABLE
} from '../host-gates/mobile-web-shell-gates'
import { pageRouteRefusalVerdict, routeViewOf, sameRouteView } from '../routing/page-route-policy'
import { pageDocumentStatePatch } from '../page-document/page-document-state'
import { openCached, rendersRoute } from '../update-recovery/mobile-web-shell-cached-generation'
import { step } from './mobile-web-shell-session-step'
import { onCacheRead } from './mobile-web-shell-cache-read'
import {
  acceptsEvent,
  onCheckClaim,
  onCheckFailed,
  onCheckManifest,
  onCheckStaged,
  onNoticeDismissed
} from './mobile-web-shell-update-check'
import { reducePageDocumentLifecycle } from '../page-document/page-document-lifecycle'
import {
  reduceRetryPressed,
  reduceShellFailed,
  type RefetchAfterDelete
} from '../update-recovery/shell-failure-recovery'

export function createMobileWebShellSession(
  routePathname: string,
  wide = false,
  appNamesRoute = true
): MobileWebShellSession {
  return {
    routePathname,
    appNamesRoute,
    wide,
    pageRoutes: [],
    pageRouteGrants: [],
    routeGrants: [],
    routes: undefined,
    ownsHostArea: false,
    state: CHECKING,
    retriedOnce: false,
    remountedOnce: false,
    reclaimedOnce: false,
    pageRemountedOnce: false,
    pageReady: false,
    pagePainted: false,
    documentLoaded: false,
    pageBackClaimed: false,
    gates: null,
    cached: null,
    notice: null,
    noticeSeq: 0,
    updateCheck: null,
    checkSeq: 0,
    commitIncident: null,
    requestedBuildId: null,
    requestedCompat: null,
    verdicted: false,
    manifestFirst: false,
    pageFaultBuildId: null,
    flow: 0
  }
}

// Route initial entry, retry and recovery through the same gates; run before-effects even when gates close so suspect cache still gets deleted.
function startFlow(
  session: MobileWebShellSession,
  gates: MobileWebShellGates,
  patch: Partial<MobileWebShellSession> = {},
  before: readonly MobileWebShellSessionEffect[] = []
): MobileWebShellStep {
  // Advance flow so replaced work and duplicate mid-check status refetches cannot land here.
  // The replacement reads at its own first open verdict, so an owed resume read is redundant; the episode stays.
  const base = {
    updateCheck: null,
    resumeCheckDue: false,
    requestedBuildId: null,
    requestedCompat: null,
    verdicted: false,
    ...patch,
    gates,
    flow: session.flow + 1
  }
  const gated = gateState(gateVerdict(gates), patch.retriedOnce ?? session.retriedOnce)
  if (gated !== null) {
    return step(session, { ...base, state: gated }, before)
  }
  // Every other verdict reads cache: cached bytes may render before the host answers, and only talking waits for it.
  return step(session, { ...base, state: CHECKING }, [...before, { kind: 'open-cache' }])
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
    return onUpdateManifest(session, manifest)
  }
  // Check version/schema before routes because incompatible manifests cannot reliably describe a screen.
  const verdict = evaluateMobileWebBundleCompat({
    hostCapabilities: gates.hostCapabilities,
    hostStatus: gates.hostStatus,
    manifest
  })
  if (verdict.kind === 'blocked') {
    return step(session, { state: { kind: 'wall', verdict } })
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
    return step(session, { ...view, state })
  }
  // Build ids digest assets, so matching ids can open cached bytes unchanged.
  const cached = session.cached
  if (cached?.buildId === manifest.buildId) {
    // The host confirms the saved build is its current one: no update is pending, so no fallback remains to explain.
    const incident = session.commitIncident
    const settled = incident?.cachedBuildId === manifest.buildId
    const opened = openCached(session, cached, {
      ...view,
      verdicted: true,
      notice: null,
      ...(settled ? { commitIncident: null } : {})
    })
    return settled && incident !== null
      ? {
          session: opened.session,
          effects: [{ kind: 'ack-commit-incident', id: incident.id }, ...opened.effects]
        }
      : opened
  }
  return step(
    session,
    {
      ...view,
      verdicted: true,
      requestedBuildId: manifest.buildId,
      requestedCompat: manifest,
      state: {
        kind: 'fetching',
        completedAssets: 0,
        totalAssets: manifest.totalAssets,
        receivedBytes: 0,
        totalBytes: manifest.totalBytes
      }
    },
    [{ kind: 'download' }]
  )
}

// Reenter gates after failure: ready may hold unreadable reconnect status, which must not become a bundle-unavailable wall.
const refetchAfterDelete: RefetchAfterDelete = (session, gates) =>
  startFlow(session, gates, { retriedOnce: true, cached: null }, [{ kind: 'delete-cache' }])

function onLayoutChanged(session: MobileWebShellSession, wide: boolean): MobileWebShellStep {
  if (session.state.kind === 'failed' && session.state.reason === 'host-profile-unreadable') {
    return step(session, { wide })
  }
  const view = routeViewOf(session.routes, session.routePathname, wide)
  if (session.gates === null || sameRouteView(view, session)) {
    return step(session, { wide })
  }
  // Preserve the flow and check counters so startFlow advances beyond every result still in flight, and
  // the episode so its dismissal survives the layout.
  const fresh = {
    ...createMobileWebShellSession(session.routePathname, wide, session.appNamesRoute),
    flow: session.flow,
    checkSeq: session.checkSeq,
    notice: session.notice,
    noticeSeq: session.noticeSeq
  }
  return startFlow(fresh, session.gates)
}

// Keep transitions pure; the runner may drop abandoned results, while this guard rejects late results it reports.
export function reduceMobileWebShellSession(
  session: MobileWebShellSession,
  event: MobileWebShellSessionEvent
): MobileWebShellStep {
  if (!acceptsEvent(session, event)) {
    return step(session, {})
  }
  const stepped = reduceAccepted(session, event)
  // A check and an owed read belong to the document on screen; any other state drops both.
  const next = stepped.session
  return showsDocument(next.state) || (next.updateCheck === null && next.resumeCheckDue !== true)
    ? stepped
    : { session: { ...next, updateCheck: null, resumeCheckDue: false }, effects: stepped.effects }
}

function reduceAccepted(
  session: MobileWebShellSession,
  event: MobileWebShellSessionEvent
): MobileWebShellStep {
  switch (event.type) {
    case 'gates-changed':
      if (awaitsGates(session.state)) {
        return session.gates === null || gateKey(session.gates) !== gateKey(event.gates)
          ? startFlow(session, event.gates)
          : step(session, { gates: event.gates })
      }
      return session.state.kind === 'ready'
        ? onDocumentGates(session, event.gates, session.state.compat, startFlow)
        : step(session, { gates: event.gates })
    case 'cache-read':
      return onCacheRead(session, event)
    case 'manifest-read':
      return 'check' in event
        ? onCheckManifest(session, event.manifest)
        : onManifestRead(session, event.manifest)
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
    case 'activated':
      return onActivated(session, event, startFlow)
    case 'download-failed':
      if ('check' in event) {
        return onCheckFailed(session, event.cause)
      }
      return showsDocument(session.state)
        ? onUpdateFailed(session, event.cause)
        : onDownloadFailed(session, event.cause)
    case 'update-staged':
      return onCheckStaged(session, event.buildId)
    case 'update-claim':
      return onCheckClaim(session, event.result)
    case 'notice-dismissed':
      return onNoticeDismissed(session, event.id)
    case 'shell-failed':
      return reduceShellFailed(session, event.reason, refetchAfterDelete, event.reclaimed === true)
    case 'remounted':
    case 'document-started':
    case 'document-loaded':
    case 'page-ready-deadline':
    case 'document-load-deadline':
      return reducePageDocumentLifecycle(session, event, (failed) =>
        reduceShellFailed(failed, 'document-load-failed', refetchAfterDelete)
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
              reclaimedOnce: false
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
  }
}
