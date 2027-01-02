/**
 * One orchestrator step for a distro: the pending-Remove and replaced-distro checks, the
 * running-distro gate, then the preview and, when it is clear, the move. Every wait re-reads the
 * record, so a choice the user made meanwhile (a release, Not now) wins over the step's stale view.
 */
import { wslMoveJournalKey } from '#shared/wsl-move/wsl-move-cutover'
import { wslMoveStartFieldsOf } from '#shared/wsl-move/wsl-move-request'
import { wslMoveErrorCode } from '#shared/wsl-move/wsl-move-error-code'
import type {
  WslHostFailedStep,
  WslHostHang,
  WslHostWslError,
  WslHostFailureReason,
  WslSharedServerKind
} from '#shared/remote-runtime/wsl-hosts/wsl-host-failure-reason'
import type {
  WslMovePreview,
  WslMoveRefusal,
  WslMoveResult
} from '#shared/wsl-move/wsl-move-driver-types'
import type {
  WslMoveOrchestratorRecord,
  WslMoveOrchestratorTrigger
} from '#shared/wsl-move/wsl-move-orchestrator-types'
import {
  withWslMoveAutoMoveNoticeConfirmed,
  withWslMoveUserAskLapsed,
  withWslMoveUserListEdits
} from './wsl-move-orchestrator-retake'
import {
  applyWslMoveNewHostRefused,
  applyWslMovedDistroVerdict,
  applyWslMoveHostRemovalPending,
  applyWslMoveHostRemovalSettled,
  wslMoveGivenUp,
  type WslMovedDistroVerdict
} from './wsl-move-orchestrator-external-transitions'
import type {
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
import { logWslMoveNotMoved } from './wsl-move-orchestrator-end-log'
import { withAcceptedWslDistro } from '../quiescence/wsl-move-moved-distro-check'
import { readWslMoveFinishedMove } from './wsl-move-orchestrator-finished-move'
import { classifyWslMoveOutcome, wslMoveThrough } from './wsl-move-orchestrator-outcome'
import { endsWithNothingToMove, settleUnfinishedWslMove } from './wsl-move-orchestrator-settle'
import type { WslMoveNewHostOffer } from './wsl-move-orchestrator-queued-wakes'
import { releaseOldMovesForNewHost, settledOnNewHost } from './wsl-move-orchestrator-new-host'
import { withoutWslMoveFailedTries } from './wsl-move-orchestrator-failing'
import { hostNotReady, userPresent } from './wsl-move-orchestrator-away'
import {
  endsHostSetupWait,
  hostSetupWait,
  isHostSetupError,
  withHostSetupDisproved,
  withHostSetupWaitEnded
} from './wsl-move-orchestrator-host-setup-wait'
import { withWslMoveStoredParkTold } from './wsl-move-orchestrator-notice'

export type WslMoveOrchestratorStepContext = {
  ports: WslMoveOrchestratorPorts
  /** The distro's record when the step began. */
  record: WslMoveOrchestratorRecord
  /** True when the stored record is no longer `seen` (the user's list marks aside). */
  changedUnder: (seen: WslMoveOrchestratorRecord) => boolean
  /** The record stored now. */
  current: () => WslMoveOrchestratorRecord | undefined
  /** `taken`: the old moves are released before the preview. */
  newHost?: WslMoveNewHostOffer
  /** A timer step re-checking a move that waited for the user to step away (no host may be up). */
  awayRecheck?: boolean
  /** Distros whose last set-up by Orca's own move a stop may have cut off; none got through since. */
  cutOffSetUps: Set<string>
  /** Waits until no other distro moves; false when the user's own step takes over meanwhile. */
  ownTurn: () => Promise<boolean>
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

const DISTRO_UNVERIFIED: WslMoveRefusal = {
  outcome: 'refused',
  code: 'wsl_move_distro_unverified'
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
 * names how present), its re-check could not tell whether the distro runs (`unverified`), or the
 * distro is stopped (`notRunning`): nothing reports a start from outside Orca.
 * `hostFailed`: the host could not be set up or connected; reported, not re-checked.
 * `keptDisconnected`: the user keeps the host disconnected; likewise.
 * `held`: a timer step that learned nothing (no host up), which leaves any re-check as it was.
 */
export type WslMoveOrchestratorStepEnd =
  | { away: Exclude<WslMovePresence, 'away'> }
  | { unverified: true }
  | { notRunning: true }
  | {
      hostFailed: WslHostFailureReason
      step?: WslHostFailedStep
      hang?: WslHostHang
      wslError?: WslHostWslError
      sharedServer?: WslSharedServerKind
    }
  | { keptDisconnected: true }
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
  const throughOf = (cause: WslMovePreview | WslMoveResult) =>
    wslMoveThrough(cause, ports.leavesProjects(distro, cause))
  const apply = (
    record: WslMoveOrchestratorRecord,
    cause: WslMovePreview | WslMoveResult,
    paused = false
  ): WslMoveOrchestratorRecord => {
    const outcome = classifyWslMoveOutcome(cause)
    return outcome.next === 'distro-replaced'
      ? applyWslMovedDistroVerdict(record, 'replaced', now())
      : applyWslMoveOutcome(record, outcome, {
          now: now(),
          appVersion: ports.appVersion,
          trigger,
          through: throughOf(cause),
          paused
        })
  }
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
  const finished = readWslMoveFinishedMove(ports, distro)
  if (finished === 'unknown') {
    return
  }
  const confirmed =
    finished && trigger !== 'timer'
      ? withWslMoveAutoMoveNoticeConfirmed(record, finished.migrationId)
      : record
  if (confirmed !== record) {
    record = commit(confirmed)
  }
  // The user's Move to a replaced distro's host already answered that check: it goes ahead.
  const checkDistro = (): Promise<WslMovedDistroVerdict> =>
    ports
      .checkMovedDistro(distro, finished && withAcceptedWslDistro(finished, record.acceptedDistro))
      .catch((): WslMovedDistroVerdict => 'unknown')
  let verdict: WslMovedDistroVerdict | null = null
  if (finished && trigger !== 'timer' && context.newHost !== 'taken') {
    verdict = await checkDistro()
    if (changedUnder(record)) {
      return
    }
    if (verdict === 'unknown' && trigger === 'user') {
      commit(
        context.newHost === 'shown'
          ? applyWslMoveNewHostRefused(record, { failed: 'registry-unreadable' }, now())
          : apply(record, DISTRO_UNVERIFIED)
      )
      return
    }
    record = commit(applyWslMovedDistroVerdict(record, verdict, now()))
    if (verdict === 'replaced' || record.state.kind === 'distro-replaced') {
      // Only the user's Move to host releases the old moves first; a plain Retry gets that offer.
      return
    }
  }
  if (trigger === 'user' && context.newHost === 'taken') {
    const released = await releaseOldMovesForNewHost(
      { ports, record, changedUnder, commit },
      distro,
      finished
    )
    if (!released) {
      return
    }
    record = released
  }
  const lapsed = withWslMoveUserAskLapsed(record, now())
  if (lapsed !== record) {
    record = commit(lapsed)
  }
  const hostWaitEnded = endsHostSetupWait(trigger) ? withHostSetupWaitEnded(record, now()) : record
  if (hostWaitEnded !== record) {
    record = commit(hostWaitEnded)
  }
  /**
   * Asked right before an automatic step connects, which may install Orca's server: a timer only
   * here, so waiting never polls the registry. The user's own step is asked by the driver.
   */
  const isSameDistro = async (): Promise<boolean> => {
    if (verdict !== 'present') {
      verdict = await checkDistro()
      if (changedUnder(record)) {
        return false
      }
      if (verdict === 'gone' && !finished) {
        return true
      }
      if (verdict === 'unknown' && record.state.kind === 'parked') {
        return false
      }
      record = commit(
        verdict === 'unknown'
          ? apply(record, DISTRO_UNVERIFIED)
          : applyWslMovedDistroVerdict(record, verdict, now())
      )
    }
    return verdict === 'present'
  }
  if (trigger !== 'user') {
    const step = { ports, record, changedUnder, commit, apply, isSameDistro }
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
  const key = wslMoveJournalKey(distro)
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
  if (own) {
    if (!(await context.ownTurn())) {
      return { held: true }
    }
    if (changedUnder(record) || !ports.autoMoveEnabled() || !ports.autoMovesBridgeProjects()) {
      return
    }
  }
  // Orca's own move sleeps the user's terminals: never while they are at the computer. Before the
  // host is touched or an attempt is spent; the caller checks again later.
  const present = own ? await userPresent(ports) : undefined
  if (changedUnder(record)) {
    return
  }
  if (present) {
    if (ports.isHostReady(distro)) {
      commit(withHostSetupDisproved(record, now()))
    }
    return present
  }
  if (trigger !== 'user' && !(await isSameDistro())) {
    return
  }
  if (trigger !== 'user' && (trigger !== 'timer' || !ports.isHostReady(distro))) {
    const seen = record
    const readiness = await ports
      .prepareHost(distro, () => !changedUnder(seen), own || trigger !== 'project-opened')
      .catch((): WslMoveHostReadiness => 'unverifiable')
    if (readiness !== 'ready' || changedUnder(record)) {
      if (isHostSetupError(readiness) && !changedUnder(record)) {
        if (isSetUpCutOff(readiness, own, context.cutOffSetUps, key)) {
          return { unverified: true }
        }
        // Nothing else would wake a move whose host could not be set up.
        const { refused, waits } = hostSetupWait(record, readiness, (refusal) =>
          apply(record, refusal)
        )
        commit(waits, refused)
        const { failed, step, hang, wslError } = readiness
        return { hostFailed: failed, step, hang, wslError }
      }
      // Back at the computer during the read, or no answer yet: either way, the re-check stays.
      const back = own ? await userPresent(ports) : undefined
      return back ?? hostNotReady(readiness, own, awayRecheck)
    }
  }
  if (trigger !== 'user') {
    context.cutOffSetUps.delete(key)
  }
  // A wake resuming the user's deferred Retry still starts their move.
  const initiator = trigger === 'user' || record.userAsked ? 'user' : 'auto'
  const asked = record
  const preview = await settle(() =>
    ports.preview(distro, trigger === 'user', initiator, () => !changedUnder(asked))
  )
  if (changedUnder(record)) {
    return
  }
  // The preview settled what the cut-off try left; a new move could crash Orca at every start.
  if (own && preview.outcome === 'ready' && record.oneMoreTryUsed === 'cut-off') {
    commit(wslMoveGivenUp(record, now()))
    return
  }
  // The user came back during the preview: it changed nothing, so it is simply dropped.
  const back = own && preview.outcome === 'ready' ? await userPresent(ports) : undefined
  if (changedUnder(record)) {
    return
  }
  if (back) {
    commit(withoutWslMoveFailedTries(record, now(), throughOf(preview)))
    return back
  }
  const applied = apply(record, preview)
  const previewed =
    context.newHost === 'taken' ? settledOnNewHost(applied, finished, now()) : applied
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
  const wanted = () =>
    !changedUnder(started) && (initiator !== 'auto' || ports.autoMovesBridgeProjects())
  const stillWanted = async (): Promise<boolean> => {
    if (!wanted()) {
      return false
    }
    cameBack = initiator === 'auto' ? await userPresent(ports) : undefined
    return !cameBack && wanted()
  }
  const result = await settle(() =>
    ports.start(distro, stillWanted, fromPreview, initiator, prepare)
  )
  // Refused before anything started: not a cancel (that parks as Not now) nor an attempt.
  if (cameBack && result.outcome === 'refused' && result.code === 'wsl_move_cancelled') {
    const current = context.current()
    if (current?.state.kind === 'moving') {
      // The driver's own check comes after the re-take's automations went back on: kept on.
      const back = withWslMoveOrchestratorState(current, asked.state, now(), {
        // Nothing slept, so a parked distro's try is not used.
        appVersion: asked.appVersion,
        oneMoreTryUsed: asked.oneMoreTryUsed
      })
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
    logWslMoveNotMoved(result, commit(prepared ? settled : next, result, prepared), now())
  }
  return undefined
}

/** Whether the computer's sleep or a stopped distro may have ended the set-up: checked again, not counted. */
function isSetUpCutOff(
  readiness: Extract<WslMoveHostReadiness, object>,
  own: boolean,
  cutOffSetUps: Set<string>,
  key: string
): boolean {
  if (readiness.slept) {
    return true
  }
  // The first time only: twice in a row, the set-up itself may be what ends the distro.
  if (!own || !readiness.maybeStopped || cutOffSetUps.has(key)) {
    return false
  }
  cutOffSetUps.add(key)
  return true
}
