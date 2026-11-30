import { evaluateMobileWebBundleCompat } from '../../transport/web-bundle/mobile-web-bundle-compat'
import type {
  MobileWebShellEffectTag,
  MobileWebShellManifestFacts,
  MobileWebShellSession,
  MobileWebShellSessionEvent,
  MobileWebShellSessionState,
  MobileWebShellStep
} from './mobile-web-shell-session-contract'
import {
  readFailureSide,
  type MobileWebShellUpdateFailureCause
} from '../update-recovery/mobile-web-shell-update-failure'
import { updateFailureRecordEffect } from '../update-recovery/mobile-web-shell-update-failure-outcome'
import { gateVerdict } from '../host-gates/mobile-web-shell-gates'
import { step } from './mobile-web-shell-session-step'

// A page on screen or about to open from cache, as opposed to a download about to become one.
export function showsDocument(state: MobileWebShellSessionState): boolean {
  return state.kind === 'ready' || (state.kind === 'activating' && state.source === 'cache')
}

// The one fence shared by the reducer, the lifecycle log and the effect runner: a check's results land
// only on the document it checks, a flow's only on that flow.
export function acceptsEvent(
  session: MobileWebShellSession,
  event: MobileWebShellSessionEvent | MobileWebShellEffectTag
): boolean {
  if ('check' in event) {
    return showsDocument(session.state) && session.updateCheck?.id === event.check
  }
  if ('flow' in event) {
    return event.flow === session.flow
  }
  return true
}

// Start an episode only from none: a repeat or a change of cause keeps the same id and its dismissal.
export function withFailureNotice(
  session: MobileWebShellSession
): Pick<MobileWebShellSession, 'notice' | 'noticeSeq'> {
  if (session.notice !== null) {
    return { notice: session.notice, noticeSeq: session.noticeSeq }
  }
  const id = session.noticeSeq + 1
  return { notice: { id, dismissed: false }, noticeSeq: id }
}

// A stale tap names an earlier episode and changes nothing.
export function onNoticeDismissed(session: MobileWebShellSession, id: number): MobileWebShellStep {
  return session.notice?.id === id && !session.notice.dismissed
    ? step(session, { notice: { id, dismissed: true } })
    : step(session, {})
}

// Issue one background read against the shown document; every issuance settles any owed read.
export function issueCheck(
  session: MobileWebShellSession,
  patch: Partial<MobileWebShellSession> = {}
): MobileWebShellStep {
  const id = session.checkSeq + 1
  return step(
    session,
    {
      ...patch,
      checkSeq: id,
      updateCheck: { id, offeredBuildId: null, lapsed: false, reopened: false, followUp: false },
      resumeCheckDue: false
    },
    [{ kind: 'read-manifest', check: id }]
  )
}

type CheckOutcome = { readonly transport: boolean }

// The single point where an ending check may owe another read: a transport loss, or a resume that arrived
// while it ran. It reads now only when the gates are open and something external has happened since.
function finishCheck(
  session: MobileWebShellSession,
  outcome: CheckOutcome,
  patch: Partial<MobileWebShellSession> = {},
  effects: MobileWebShellStep['effects'] = []
): MobileWebShellStep {
  const check = session.updateCheck
  const ended = { ...patch, updateCheck: null }
  if (check === null || !(outcome.transport || check.followUp)) {
    return step(session, ended, effects)
  }
  const open = session.gates !== null && gateVerdict(session.gates).kind === 'open'
  if (open && (!outcome.transport || check.reopened || check.followUp)) {
    const issued = issueCheck(session, patch)
    return { session: issued.session, effects: [...effects, ...issued.effects] }
  }
  return step(session, { ...ended, resumeCheckDue: true }, effects)
}

// A newer build behind a running page stages for a later entry, or for a resume where every page reading it may reload.
export function onCheckManifest(
  session: MobileWebShellSession,
  manifest: MobileWebShellManifestFacts
): MobileWebShellStep {
  const gates = session.gates
  const check = session.updateCheck
  if (gates === null || check === null) {
    return finishCheck(session, { transport: false })
  }
  const shown = session.state.kind === 'ready' ? session.state.buildId : session.cached?.buildId
  const verdict = evaluateMobileWebBundleCompat({
    hostCapabilities: gates.hostCapabilities,
    hostStatus: gates.hostStatus,
    manifest
  })
  if (verdict.kind === 'blocked') {
    // A blocked offer proves nothing about the shown page.
    return finishCheck(session, { transport: false })
  }
  if (manifest.buildId === shown) {
    // The host confirms the shown build: no fallback remains, including a held failed commit whose saved
    // page is this build, so its later cache activation cannot raise the banner again.
    const incident = session.commitIncident
    return incident !== null && incident.cachedBuildId === manifest.buildId
      ? finishCheck(session, { transport: false }, { notice: null, commitIncident: null }, [
          { kind: 'ack-commit-incident', id: incident.id }
        ])
      : finishCheck(session, { transport: false }, { notice: null })
  }
  return step(
    session,
    {
      requestedBuildId: manifest.buildId,
      updateCheck: { ...check, offeredBuildId: manifest.buildId }
    },
    [{ kind: 'stage-update', check: check.id }]
  )
}

export function onCheckStaged(session: MobileWebShellSession, buildId: string): MobileWebShellStep {
  const offered = session.updateCheck?.offeredBuildId
  return finishCheck(session, { transport: false }, buildId === offered ? { notice: null } : {})
}

// Already staged proves the offered build verified; a refusal was recorded once, where its commit failed.
export function onCheckClaim(
  session: MobileWebShellSession,
  result: 'already-staged' | 'refused'
): MobileWebShellStep {
  return finishCheck(
    session,
    { transport: false },
    result === 'already-staged' ? { notice: null } : {}
  )
}

// A failed check keeps the page and leaves Troubleshoot evidence; only a bundle-side failure shows the notice.
export function onCheckFailed(
  session: MobileWebShellSession,
  cause: MobileWebShellUpdateFailureCause
): MobileWebShellStep {
  const bundle = readFailureSide(cause.reason) === 'bundle'
  const record = updateFailureRecordEffect(session, cause, session.state, {
    offeredBuildId: session.updateCheck?.offeredBuildId ?? null
  })
  return finishCheck(session, { transport: !bundle }, bundle ? withFailureNotice(session) : {}, [
    record
  ])
}
