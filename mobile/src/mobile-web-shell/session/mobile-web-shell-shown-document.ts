import type { MobileWebBundleCompatManifest } from '../../transport/web-bundle/mobile-web-bundle-compat'
import type {
  MobileWebShellGates,
  MobileWebShellManifestFacts,
  MobileWebShellSession,
  MobileWebShellSessionEffect,
  MobileWebShellSessionEvent,
  MobileWebShellStep
} from './mobile-web-shell-session-contract'
import {
  readFailureSide,
  type MobileWebShellUpdateFailureCause
} from '../update-recovery/mobile-web-shell-update-failure'
import { updateFailureRecordEffect } from '../update-recovery/mobile-web-shell-update-failure-outcome'
import { cachedGenerationWall, gateVerdict } from '../host-gates/mobile-web-shell-gates'
import { CLEAR_PAGE_DOCUMENT_STATE } from '../page-document/page-document-state'
import { step } from './mobile-web-shell-session-step'
import { AWAIT_DOCUMENT_LOAD } from '../page-document/page-document-lifecycle'
import {
  issueCheck,
  onCheckManifest,
  showsDocument,
  withFailureNotice
} from './mobile-web-shell-update-check'

export { showsDocument }

// The reducer's flow entry, for a document the verdict sends back through the manifest.
type Reenter = (
  session: MobileWebShellSession,
  gates: MobileWebShellGates,
  patch?: Partial<MobileWebShellSession>
) => MobileWebShellStep

// Judge the shown document against each new connection's status; until one opens it, gates are only stored and the bridge holds.
export function onDocumentGates(
  shown: MobileWebShellSession,
  gates: MobileWebShellGates,
  compat: MobileWebBundleCompatManifest,
  reenter: Reenter
): MobileWebShellStep {
  const verdict = gateVerdict(gates)
  const check = shown.updateCheck
  // A usable edge counts only if it follows this lapse; an earlier reopen is void.
  const session =
    check !== null && verdict.kind !== 'open'
      ? { ...shown, updateCheck: { ...check, lapsed: true, reopened: false } }
      : shown
  if (verdict.kind === 'wall') {
    return step(session, { gates, state: { kind: 'wall', verdict: verdict.verdict } })
  }
  if (verdict.kind === 'status-unreadable' && !session.verdicted) {
    // A page that never talked shows the status failure an entry would, instead of waiting on a verdict that may never come.
    return reenter(session, gates)
  }
  if (verdict.kind !== 'open') {
    return step(session, { gates })
  }
  const wall = cachedGenerationWall(verdict, gates, compat)
  if (wall === null) {
    if (check !== null) {
      // The check in flight serves this verdict; an edge after a lapse lets its transport loss read again.
      return step(session, {
        gates,
        updateCheck: check.lapsed ? { ...check, lapsed: false, reopened: true } : check
      })
    }
    // The first open verdict, and the first after a resume, check for a newer build behind the running page.
    return session.verdicted && !session.resumeCheckDue
      ? step(session, { gates })
      : issueCheck(session, { gates, verdicted: true })
  }
  // A page that may have talked walls instead of reloading under the user (design 3.11).
  if (session.verdicted) {
    return step(session, { gates, state: { kind: 'wall', verdict: wall } })
  }
  // Bytes opened before any verdict never talked: reenter so the desktop's manifest decides, as an entry without cache would.
  return reenter(session, gates)
}

// A resume asks again, since a desktop updated while the app was away would otherwise wait for the next launch.
// A swap reopens through the same gates: the open-cache commits the waiting build and the page reopens where it was.
export function onResumeEvent(
  session: MobileWebShellSession,
  event: 'app-resumed' | 'update-swap',
  reenter: Reenter
): MobileWebShellStep {
  const gates = session.gates
  if (session.state.kind !== 'ready' || gates === null) {
    return step(session, {})
  }
  if (event === 'update-swap') {
    return reenter(session, gates, { cached: null })
  }
  const check = session.updateCheck
  if (check !== null) {
    // Absorbed: the check in flight owes one follow-up read when it ends.
    return step(session, { updateCheck: { ...check, followUp: true }, resumeCheckDue: false })
  }
  // A page still awaiting its first verdict asks once that verdict opens.
  return session.verdicted
    ? onDocumentGates({ ...session, resumeCheckDue: true }, gates, session.state.compat, reenter)
    : step(session, {})
}

// A flow's own read that lands on a shown page is judged as that page's check.
export function onUpdateManifest(
  session: MobileWebShellSession,
  manifest: MobileWebShellManifestFacts
): MobileWebShellStep {
  const id = session.updateCheck?.id ?? session.checkSeq + 1
  const checked: MobileWebShellSession = {
    ...session,
    checkSeq: Math.max(session.checkSeq, id),
    resumeCheckDue: false,
    updateCheck: session.updateCheck ?? {
      id,
      offeredBuildId: null,
      lapsed: false,
      reopened: false,
      followUp: false
    }
  }
  return onCheckManifest(checked, manifest)
}

// A flow's own failure behind a shown page keeps the page and leaves Troubleshoot evidence.
export function onUpdateFailed(
  session: MobileWebShellSession,
  cause: MobileWebShellUpdateFailureCause
): MobileWebShellStep {
  return step(
    session,
    readFailureSide(cause.reason) === 'bundle' ? withFailureNotice(session) : {},
    [updateFailureRecordEffect(session, cause, session.state)]
  )
}

export function onActivated(
  session: MobileWebShellSession,
  event: Extract<MobileWebShellSessionEvent, { type: 'activated' }>,
  reenter: Reenter
): MobileWebShellStep {
  const fromCache = session.state.kind === 'activating' && session.state.source === 'cache'
  const compat = fromCache ? session.cached?.compat : session.requestedCompat
  if (compat == null) {
    return step(session, {})
  }
  // Count only download activation as an update; opening cache does not. A newer build proves the page current.
  const incident = session.commitIncident
  const landed: MobileWebShellSessionEffect[] =
    !fromCache && incident !== null ? [{ kind: 'ack-commit-incident', id: incident.id }] : []
  const opened = step(
    session,
    {
      ...(fromCache ? {} : { notice: null, commitIncident: null }),
      ...CLEAR_PAGE_DOCUMENT_STATE,
      state: {
        kind: 'ready',
        generationDirectory: event.generationDirectory,
        sessionId: event.sessionId,
        buildId: event.buildId,
        totalBytes: event.totalBytes,
        elapsedMs: event.elapsedMs,
        compat
      }
    },
    fromCache
      ? [AWAIT_DOCUMENT_LOAD]
      : [...landed, { kind: 'forget-update-failures' }, AWAIT_DOCUMENT_LOAD]
  )
  // Gates that landed while activating judge the new document now.
  const judged =
    opened.session.gates === null
      ? { session: opened.session, effects: [] }
      : onDocumentGates(opened.session, opened.session.gates, compat, reenter)
  const effects = [...opened.effects, ...judged.effects]
  // The failed commit's banner appears only once its saved page has actually opened; a wall or a re-entry waits.
  if (
    fromCache &&
    incident !== null &&
    judged.session.state.kind === 'ready' &&
    judged.session.state.buildId === incident.cachedBuildId
  ) {
    return {
      session: { ...judged.session, ...withFailureNotice(judged.session), commitIncident: null },
      effects: [...effects, { kind: 'ack-commit-incident', id: incident.id }]
    }
  }
  return { session: judged.session, effects }
}
