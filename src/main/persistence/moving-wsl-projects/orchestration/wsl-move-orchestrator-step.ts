/**
 * One orchestrator step for a distro: the pending-Remove and replaced-distro checks, the
 * running-distro gate, then the preview and, when it is clear, the move. Every wait re-reads the
 * record, so a choice the user made meanwhile (a release, Not now) wins over the step's stale view.
 */
import { sliceAtCodeUnitLimit } from '../../../../shared/text/surrogate-safe-text-slice'
import { wslMoveStartFieldsOf } from '../../../../shared/wsl-move/wsl-move-request'
import { wslMoveErrorCode } from '../../../../shared/wsl-move/wsl-move-error-code'
import type {
  WslMovePreview,
  WslMoveResult
} from '../../../../shared/wsl-move/wsl-move-driver-types'
import type {
  WslMoveNewHostFailure,
  WslMoveOrchestratorRecord,
  WslMoveOrchestratorTrigger
} from '../../../../shared/wsl-move/wsl-move-orchestrator-types'
import type { WslMoveNewHostRelease } from '../cutover-recovery/wsl-move-new-host-release'
import {
  withWslMoveAutoMoveNoticeConfirmed,
  withWslMoveUserAskLapsed,
  withWslMoveUserListEdits
} from './wsl-move-orchestrator-retake'
import {
  applyWslMoveNewHostAccepted,
  applyWslMoveNewHostRefused,
  applyWslMoveNewHostReleased,
  applyWslMovedDistroVerdict,
  applyWslMoveHostRemovalPending,
  applyWslMoveHostRemovalSettled,
  type WslMovedDistroVerdict
} from './wsl-move-orchestrator-external-transitions'
import type {
  WslMoveFinishedMove,
  WslMoveHostReadiness,
  WslMoveOrchestratorPorts,
  WslMovePresence
} from './wsl-move-orchestrator-ports'
import {
  applyWslMoveOutcome,
  mayStartWslMove,
  withWslMoveOrchestratorState,
  wslMoveIsWaiting
} from './wsl-move-orchestrator-transitions'
import { classifyWslMoveOutcome } from './wsl-move-orchestrator-outcome'
import { endsWithNothingToMove, settleUnfinishedWslMove } from './wsl-move-orchestrator-settle'
import { userPresent } from './wsl-move-orchestrator-away'
import { withWslMoveStoredParkTold } from './wsl-move-orchestrator-notice'

export type WslMoveOrchestratorStepContext = {
  ports: WslMoveOrchestratorPorts
  /** The distro's record when the step began. */
  record: WslMoveOrchestratorRecord
  /** True when the stored record is no longer `seen` (the user's list marks aside). */
  changedUnder: (seen: WslMoveOrchestratorRecord) => boolean
  /** The record stored now. */
  current: () => WslMoveOrchestratorRecord | undefined
  /** The user's Move from `distro-replaced`: the old moves are released before the preview. */
  newHost?: boolean
  /** A timer step re-checking a move that waited for the user to step away (no host may be up). */
  awayRecheck?: boolean
  /**
   * Stores the record and returns the one now stored. `retakeSettled`: the start already turned on
   * the re-take's automations it moves, so those it drops stay off.
   */
  commit: (
    next: WslMoveOrchestratorRecord,
    cause?: WslMovePreview | WslMoveResult,
    retakeSettled?: boolean
  ) => WslMoveOrchestratorRecord
}

/** The newest finished move; `unknown` when the journal cannot be read. */
export function readWslMoveFinishedMove(
  ports: Pick<WslMoveOrchestratorPorts, 'finishedMove'>,
  distro: string
): WslMoveFinishedMove | null | 'unknown' {
  try {
    return ports.finishedMove(distro)
  } catch {
    return 'unknown'
  }
}

/** The finished move as the replaced-distro check sees it: a new GUID the user's Move accepted counts as its own. */
export function wslMoveAcceptedFinishedMove(
  record: WslMoveOrchestratorRecord,
  finished: WslMoveFinishedMove
): WslMoveFinishedMove {
  const accepted = record.acceptedDistro
  return accepted?.migrationId === finished.migrationId
    ? { ...finished, distroGuid: accepted.distroGuid }
    : finished
}

/** A port that throws is a transient failure, never a lost record. */
async function settle<T extends WslMovePreview | WslMoveResult>(
  run: () => Promise<T>
): Promise<T | Extract<WslMoveResult, { outcome: 'reset' }>> {
  try {
    return await run()
  } catch (error) {
    const detail = error instanceof Error ? error.message : 'orchestrator_error'
    return { outcome: 'reset', migrationId: '', detail, errorCode: wslMoveErrorCode(error) }
  }
}

/**
 * `away`: Orca's own move was due but the user is at the computer (why); nothing was touched or
 * spent, and the caller checks again later.
 */
/**
 * Why Orca's own step stopped short, to check again soon: the user was at the computer (`away`
 * names how present), or its re-check could not tell whether the distro runs (`unverified`).
 * `held`: a timer step that learned nothing (no host up), which leaves any re-check as it was.
 */
export type WslMoveOrchestratorStepEnd =
  | { away: Exclude<WslMovePresence, 'away'> }
  | { unverified: true }
  | { held: true }
  | undefined

export async function runWslMoveOrchestratorStep(
  context: WslMoveOrchestratorStepContext,
  distro: string,
  trigger: WslMoveOrchestratorTrigger
): Promise<WslMoveOrchestratorStepEnd> {
  const { ports, changedUnder } = context
  // The user's Remove and Add on host marks, made during this step, stay on what it stores.
  const commit: WslMoveOrchestratorStepContext['commit'] = (next, cause, retakeSettled) =>
    context.commit(
      withWslMoveUserListEdits(context.current(), next, context.record),
      cause,
      retakeSettled
    )
  const now = (): number => ports.now()
  const apply = (
    record: WslMoveOrchestratorRecord,
    cause: WslMovePreview | WslMoveResult,
    paused = false
  ): WslMoveOrchestratorRecord =>
    applyWslMoveOutcome(record, classifyWslMoveOutcome(cause), {
      now: now(),
      appVersion: ports.appVersion,
      trigger,
      paused
    })
  let record = context.record
  // Before anything that could connect, add or move: even the user's Retry waits for the Remove.
  let removalPending: boolean
  try {
    removalPending = await ports.hostRemovalPending(distro)
  } catch {
    // An unreadable host record proves nothing either way; touch nothing this time.
    return
  }
  // A choice the user made during the await (a decline, Not now) wins over this stale view.
  if (changedUnder(record)) {
    return
  }
  if (removalPending) {
    commit(applyWslMoveHostRemovalPending(record, now()))
    return
  }
  // The Remove settled: a kept host (the user pressed Connect) resumes; a gone one was declined.
  if (record.state.kind === 'parked' && record.state.reason === 'removal-pending') {
    const hostKept = await ports.hasHost(distro)
    if (changedUnder(record)) {
      return
    }
    record = commit(applyWslMoveHostRemovalSettled(record, hostKept, now()))
  }
  // A timer re-check leaves the replaced-distro check to the triggers, so a deferred move never polls the registry.
  const finished = trigger === 'timer' ? null : readWslMoveFinishedMove(ports, distro)
  if (finished === 'unknown') {
    return
  }
  const confirmed = finished
    ? withWslMoveAutoMoveNoticeConfirmed(record, finished.migrationId)
    : record
  if (confirmed !== record) {
    record = commit(confirmed)
  }
  // The user's Move to a replaced distro's host already answered that check: it goes ahead.
  if (finished && !context.newHost) {
    const verdict = await ports
      .checkMovedDistro(distro, wslMoveAcceptedFinishedMove(record, finished))
      .catch((): WslMovedDistroVerdict => 'unknown')
    if (changedUnder(record)) {
      return
    }
    record = commit(applyWslMovedDistroVerdict(record, verdict, now()))
    if (record.state.kind === 'distro-replaced') {
      // Only the user's Move to host releases the old moves first; a plain Retry gets that offer.
      return
    }
  }
  if (finished && trigger === 'user' && context.newHost) {
    const release = await ports
      .releaseForNewHost(distro)
      .catch((error: unknown): WslMoveNewHostRelease => ({
        kind: 'failed',
        detail: error instanceof Error ? error.message : 'release_failed'
      }))
    if (changedUnder(record)) {
      // The user chose meanwhile: what the release turned off here must not stay off unseen.
      if (release.kind === 'released') {
        await ports.turnOnRetakeAutomations(release.automations).catch(() => {})
      }
      return
    }
    if (release.kind !== 'released') {
      commit(
        release.kind === 'held'
          ? applyWslMoveNewHostAccepted(record, finished, release.distroGuid, release.left, now())
          : applyWslMoveNewHostRefused(record, newHostRefusal(release), now())
      )
      return
    }
    record = commit(applyWslMoveNewHostReleased(record, release, now()))
  }
  const lapsed = withWslMoveUserAskLapsed(record, now())
  if (lapsed !== record) {
    record = commit(lapsed)
  }
  if (trigger !== 'user') {
    const step = { ports, record, changedUnder, commit, apply }
    const settled = await settleUnfinishedWslMove(step, distro, trigger)
    if ('end' in settled) {
      return settled.end
    }
    record = settled.record
  }
  // Stage 2 is off unless its rollout (in code, or a cached policy) reaches this install; the checks
  // above still run for every wake.
  // The user's own move waiting on a retry (a window reload, busy terminals) is not Stage 2.
  if (trigger !== 'user' && !record.userAsked && !ports.autoMovesBridgeProjects()) {
    return
  }
  // Stage 2 runs for this distro: a forever-park an older build stored from Orca's own attempts is
  // told of now (once), never while Stage 2 is off or for a step the user asked for.
  const told = trigger === 'user' ? record : withWslMoveStoredParkTold(record)
  if (told !== record) {
    record = commit(told)
  }
  if (!mayStartWslMove(record, trigger, now(), ports.appVersion)) {
    return
  }
  const own = trigger !== 'user' && !record.userAsked
  const here = { ports, record, changedUnder, commit, apply }
  if (own && (await endsWithNothingToMove(here, distro))) {
    return
  }
  // Only an explicit user action may wake a distro; every other step needs it running.
  // A timer step never connects either (connecting can hold a running distro up), except the
  // re-check of a move that waits (for the user, busy work or a retry): its host may be down or idle.
  const awayRecheck = trigger === 'timer' && context.awayRecheck === true
  const mayConnect = trigger !== 'timer' || awayRecheck || wslMoveIsWaiting(record)
  if (!mayConnect && !ports.isHostReady(distro)) {
    // Nothing learned about the user or the distro: a re-check waiting for the user stays armed.
    return { held: true }
  }
  // Orca's own move sleeps the user's terminals: never while they are at the computer. Before the
  // host is touched or an attempt is spent; the caller checks again later.
  const present = own ? userPresent(ports) : undefined
  if (present) {
    return present
  }
  if (trigger !== 'user' && (trigger !== 'timer' || !ports.isHostReady(distro))) {
    const seen = record
    const readiness = await ports
      .prepareHost(distro, () => !changedUnder(seen), own || trigger !== 'project-opened')
      .catch((): WslMoveHostReadiness => 'unverifiable')
    if (readiness !== 'ready' || changedUnder(record)) {
      // Back at the computer during the read, or no answer yet: either way, the re-check stays.
      const back = own ? userPresent(ports) : undefined
      return (
        back ?? (awayRecheck && readiness === 'unverifiable' ? { unverified: true } : undefined)
      )
    }
  }
  // A wake resuming the user's deferred Retry still starts their move.
  const initiator = trigger === 'user' || record.userAsked ? 'user' : 'auto'
  const preview = await settle(() => ports.preview(distro, trigger === 'user', initiator))
  if (changedUnder(record)) {
    return
  }
  // The user came back during the preview: it changed nothing, so it is simply dropped.
  const back = own && preview.outcome === 'ready' ? userPresent(ports) : undefined
  if (back) {
    return back
  }
  const waiting = record
  const previewed = apply(record, preview)
  // The answer goes only once a move really starts; mayStart allowed it only for the user's ask.
  record = commit(
    previewed.state.kind === 'moving' ? { ...previewed, answer: null } : previewed,
    preview
  )
  if (record.state.kind !== 'moving') {
    return
  }
  const started = record
  // The port re-checks this once it has the window's panes, just before the driver claims the run.
  const fromPreview = wslMoveStartFieldsOf(preview.outcome === 'ready' ? preview : null)
  // A re-take's automations turn back on only now, once the port has waited and still starts it:
  // the move carries those of its projects, and the rest ran here before and run here again.
  const retake = record.retakeAutomations
  let prepared = false
  const prepare = retake
    ? async () => {
        await ports.turnOnRetakeAutomations(retake)
        prepared = true
      }
    : undefined
  // The port asks this just before the driver claims the run, and the driver again right before it
  // pauses anything: a kill switch that landed during the preview, the pane wait or the driver's
  // preparation still stops Orca's own move there, and so does the user's return.
  let cameBack: WslMoveOrchestratorStepEnd
  const stillWanted = (): boolean => {
    if (changedUnder(started) || (initiator === 'auto' && !ports.autoMovesBridgeProjects())) {
      return false
    }
    cameBack = initiator === 'auto' ? userPresent(ports) : undefined
    return !cameBack
  }
  const result = await settle(() =>
    ports.start(distro, stillWanted, fromPreview, initiator, prepare)
  )
  // Refused before anything started: not a cancel (that parks as Not now) nor an attempt.
  if (cameBack && result.outcome === 'refused' && result.code === 'wsl_move_cancelled') {
    const current = context.current()
    if (current?.state.kind === 'moving') {
      // The driver's own check comes after the re-take's automations went back on: kept on.
      const back = withWslMoveOrchestratorState(current, waiting.state, now())
      const { retakeAutomations: _turnedOn, ...settled } = back
      commit(prepared ? settled : back, undefined, prepared)
    }
    return cameBack
  }
  // A record changed by something that left the move running takes the result too: a step never
  // leaves `moving` behind. One the user moved on (Not now, a Remove) keeps their choice.
  const base = changedUnder(record) ? context.current() : record
  if (base?.state.kind === 'moving') {
    const next = apply(base, result, 'paused' in result && result.paused === true)
    const { retakeAutomations: _turnedOn, ...settled } = next
    commit(prepared ? settled : next, result, prepared)
  }
  return undefined
}

const FAILURES: Record<string, WslMoveNewHostFailure> = {
  folders_unreadable: 'folders-unreadable',
  registry_unreadable: 'registry-unreadable',
  move_running: 'move-running',
  window_not_saved: 'window-not-saved'
}

/** What the offer says after the user's Move could not use the new host; never nothing. */
function newHostRefusal(
  release: Exclude<WslMoveNewHostRelease, { kind: 'held' | 'released' }>
): { unreachable: true } | { error: string } | { failed: WslMoveNewHostFailure } {
  if (release.kind === 'unreachable') {
    return { unreachable: true }
  }
  // Truncated: a connect error can carry a long remote detail, cut between code points.
  const detail = release.kind === 'connect-failed' ? release.message : release.detail
  const failed = release.kind === 'failed' ? FAILURES[release.detail] : undefined
  return failed ? { failed } : { error: sliceAtCodeUnitLimit(detail, 2_000) }
}
