import type { OrchestrationDb } from '../../db/orchestration-db'
import { coordinatorMailAtStop, type HeldRunMail } from '../../db/messages/dispatch-read-mail'
import { runLifecycleWriteTransaction } from '../../db/lifecycle-write-transaction-runner'
import { confirmUnknownWorkerStart, observeWorkerWorking } from './worker-working-observation'
import { POTENTIALLY_LIVE_REMOTE_ATTACHMENT_STATES } from '../../db/federation/remote-attachment-liveness'
import {
  hasRelayedWorkerReport,
  nextWorkerPresence,
  readWorkerPresence,
  writeWorkerPresence,
  type WorkerPresenceRow
} from '../../db/worker-presence/worker-presence-store'
import {
  approvalReportId,
  isDeliberateRest,
  isFailedLeadTurnFence,
  presenceReportId,
  sendWorkerReport,
  stopReportId,
  workerTurnStopDispatchId,
  type WorkerRestFact,
  type WorkerTurnStop,
  type WorkerTurnStopDispatch,
  type WorkerTurnStopReportDeps
} from './worker-turn-stop-report'
import { awaitsAPerson, isWorkerGone, isWorkerStartRest } from './worker-turn-stop-wording'
import { startOutcomeReportIdFor } from './start-outcome-report'
import { sliceTailAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'

const LIVE_ATTACHMENT_STATES: readonly string[] = POTENTIALLY_LIVE_REMOTE_ATTACHMENT_STATES

// Kept with an undecided rest; the report shows only the end of it.
const STORED_OUTPUT_MAX_CHARS = 2_000

export type WorkerRest = Pick<WorkerTurnStop, WorkerRestFact> & {
  reason: Exclude<WorkerTurnStop['reason'], WorkerGone['reason']>
}

export type WorkerGone = Pick<
  WorkerTurnStop,
  'lastOutput' | 'cause' | 'closedBy' | 'warning' | 'leftover' | 'neverStarted' | 'restartsOnMail'
> & { from: string; reason: 'exited' | 'lost' | 'never-ready' | 'start-failed' }

/** What an edge saw of its worker. `fence` names the rest: its process or chat turn and when it began,
 *  so the same rest seen twice is one fact and a new rest is another, even in the same presence. */
export type WorkerObservation =
  | {
      presence: 'working'
      /** A turn that began after the worker stopped, though nothing recorded the stop: a new fact. */
      newTurn?: true
    }
  | {
      presence: 'at-rest'
      fence: string
      rest: WorkerRest
      /** The key builds before the presence table gave this rest; its report must not go out twice. */
      legacyStopKey: string
      /** The whole id, for a report those builds did not key by a stop. */
      legacyReportId?: string
      /** A rest the coordinator already knows of: recorded with nothing to report. */
      unreported?: true | ((current: WorkerPresenceRow | null) => boolean)
      /** Only silence ended the turn: a rest that would be news leaves the worker working. */
      endInferred?: boolean
    }
  | {
      presence: 'gone'
      /** The process or provider that ended. A worker is gone once until it works again. */
      fence: string
      gone: WorkerGone
      legacyStopKey: string
      keepUsageLimitDeadline?: boolean
      /** Settles the Dispatch in the same transaction as recording its pending report. */
      settle?: () => WorkerTurnStop['settled']
    }

type RestReport = WorkerRest | (WorkerGone & Pick<WorkerTurnStop, 'settled'>)
type StoredRest = RestReport & {
  legacyStopKey: string
  legacyReportId?: string
  heldRunMail?: HeldRunMail
}

/** Edges only observe; whether and how the coordinator hears of it is decided below.
 *  Callers have checked the observation is current. True when a report of this rest is in mail. */
export function observeWorker(
  db: OrchestrationDb,
  target: WorkerTurnStopDispatch,
  observation: WorkerObservation,
  deps: WorkerTurnStopReportDeps,
  /** Working, or still at a prompt with one of these fences. */
  onlyIfWorkingOr?: ReadonlySet<string>
): boolean {
  const dispatchId = workerTurnStopDispatchId(target)
  const readPresence = () => readWorkerPresence(db, dispatchId)
  const current = readPresence()
  // A delayed restart observation must not replace a rest or exit already seen live.
  if (
    onlyIfWorkingOr &&
    current?.presence !== 'working' &&
    !(current?.presence === 'prompt' && onlyIfWorkingOr.has(current.fence ?? ''))
  ) {
    return false
  }
  // Whatever it does now, an earlier rest still waiting to be saved is over.
  deps.dropRestReport?.(dispatchId)
  if (observation.presence === 'working') {
    observeWorkerWorking(db, target, observation.newTurn === true)
    return false
  }
  if (observation.presence === 'gone') {
    // A worker whose Dispatch settled is gone for good, whichever edge sees it go next; one left open
    // (a chat that mail restarts) ends only the provider its fence names.
    const alreadyGone = current?.presence === 'gone' && !isDispatchOpen(db, target)
    const woken: Parameters<WorkerTurnStopReportDeps['notify']>[] = []
    const pendingOrSent = runLifecycleWriteTransaction(db.db, 'observe_worker_gone', () => {
      const row = nextWorkerPresence(current, {
        presence: 'gone',
        fence: alreadyGone ? current.fence : observation.fence,
        report: storedReport({ ...observation.gone, settled: observation.settle?.() }, observation)
      })
      if (observation.settle) {
        // A mailbox write can roll back its entire transaction. Commit the end and its pending report first.
        if (row.changed) {
          writeWorkerPresence(db, dispatchId, row)
        }
        return { ...row, changed: false }
      }
      const stored = reconcileWorkerReport(db, target, row, {
        ...deps,
        notify: (...mail) => woken.push(mail)
      })
      if (observation.keepUsageLimitDeadline && !stored) {
        throw new Error('The chat exit report could not replace its usage-limit deadline')
      }
      return stored
    })
    woken.forEach((mail) => deps.notify(...mail))
    return typeof pendingOrSent === 'boolean'
      ? pendingOrSent
      : reconcileWorkerReport(db, target, pendingOrSent, deps)
  }
  const { rest, unreported } = observation
  const quiet = typeof unreported === 'function' ? unreported(current) : unreported
  // A rest proves its turn ran, though a missed hook may have hidden the turn's start.
  if (target.kind === 'local' && !isWorkerStartRest(rest.reason)) {
    confirmUnknownWorkerStart(db, dispatchId)
  }
  // Seen again, an undecided rest is decided again: what held it back may have cleared.
  let sent = false
  const owesReport = (worker: WorkerTurnStopDispatch, presence: WorkerPresenceRow | null) => {
    let unsent = false
    sent = reconcileWorkerReport(
      db,
      worker,
      nextWorkerPresence(presence, {
        presence: awaitsAPerson(rest.reason) ? 'prompt' : 'resting',
        fence: observation.fence,
        report: quiet ? null : storedReport(rest, observation)
      }),
      deps,
      observation.endInferred,
      () => {
        unsent = true
      }
    )
    return unsent
  }
  let owed = true
  try {
    owed = owesReport(target, current)
  } catch (error) {
    console.warn('[orchestration] failed to save a worker rest', dispatchId, error)
  }
  if (owed) {
    // Nothing else tells of this rest again, so a full disk or a locked database must not lose it.
    deps.retryRestReport?.(dispatchId, async () => {
      const worker = deps.getDb() === db ? currentWorkerTarget(db, dispatchId, false) : null
      const stillOwed = worker !== null && owesReport(worker, readPresence())
      if (sent && rest.approval) {
        deps.markApprovalReported?.(rest.approval.approvalId)
      }
      return stillOwed
    })
  }
  // One report per approval: an approval already reported under another rest is in mail too.
  return (
    sent ||
    (rest.approval !== undefined &&
      target.kind === 'local' &&
      db.inbox.getMessageById(approvalReportId(dispatchId, rest.approval.approvalId)) !== undefined)
  )
}

/** What held a rest back may have cleared without the worker moving (a wait for mail that ended, or
 *  a restart that dropped every wait), or its report's mail failed: its stored rest is decided
 *  again. True when it went out now. */
export function reconsiderWorkerRest(
  db: OrchestrationDb,
  dispatchId: string,
  deps: WorkerTurnStopReportDeps
): boolean {
  const row = readWorkerPresence(db, dispatchId)
  // A gone report names how its Dispatch settled, so it is still owed once the Dispatch closed.
  const target = row?.report ? currentWorkerTarget(db, dispatchId, row.presence === 'gone') : null
  return row && target ? reconcileWorkerReport(db, target, { ...row, changed: false }, deps) : false
}

/** A wait that ended without taking coordinator mail no longer holds back the worker's rest. */
export function reconsiderRestAfterWait(mailbox: string, deps: WorkerTurnStopReportDeps): void {
  const db = deps.getDb()
  if (!db || !mailbox.startsWith('dispatch:')) {
    return
  }
  try {
    reconsiderWorkerRest(db, mailbox.slice('dispatch:'.length), deps)
  } catch (error) {
    console.warn('[orchestration] reconsidering a worker rest failed', mailbox, error)
  }
}

/** A helper that settled no longer holds back its creator's clean finish, once none is left open. */
export function reconsiderCreatorRest(mailbox: string, deps: WorkerTurnStopReportDeps): void {
  const db = deps.getDb()
  if (!db || !mailbox.startsWith('dispatch:')) {
    return
  }
  try {
    const helper = db.dispatches.getDispatchContextById(mailbox.slice('dispatch:'.length))
    const creator = helper?.creator_dispatch_id
    if (
      creator &&
      helper.status !== 'pending' &&
      helper.status !== 'dispatched' &&
      !db.dispatchLookup.hasOpenHelperDispatch(creator)
    ) {
      reconsiderWorkerRest(db, creator, deps)
    }
  } catch (error) {
    console.warn('[orchestration] reconsidering a creator rest failed', mailbox, error)
  }
}

/** The open Dispatch, or the active attachment of a paired server's worker, whose worker this is. */
function currentWorkerTarget(
  db: OrchestrationDb,
  dispatchId: string,
  settledToo: boolean
): WorkerTurnStopDispatch | null {
  const dispatch = db.dispatches.getDispatchContextById(dispatchId)
  if (dispatch) {
    return settledToo || dispatch.status === 'pending' || dispatch.status === 'dispatched'
      ? { kind: 'local', dispatch }
      : null
  }
  const attachment = db.remoteAttachments.getRemoteDispatchAttachment(dispatchId)
  return attachment && LIVE_ATTACHMENT_STATES.includes(attachment.state)
    ? { kind: 'remote', attachment }
    : null
}

/** A remote attachment settles at its Run home; this side sees only active ones. */
export function isDispatchOpen({ dispatches }: OrchestrationDb, row: WorkerTurnStopDispatch) {
  const status = row.kind === 'local' && dispatches.getDispatchContextById(row.dispatch.id)?.status
  return row.kind === 'remote' || status === 'pending' || status === 'dispatched'
}

function storedReport(report: RestReport, legacy: Omit<StoredRest, keyof RestReport>): string {
  // Trailing blank lines must not take the place of the words before them.
  const lastOutput = report.lastOutput?.trimEnd()
  return JSON.stringify({
    ...report,
    lastOutput: lastOutput && sliceTailAtCodeUnitLimit(lastOutput, STORED_OUTPUT_MAX_CHARS),
    legacyStopKey: legacy.legacyStopKey,
    ...(legacy.legacyReportId ? { legacyReportId: legacy.legacyReportId } : {})
  })
}

/** Decides, words and sends the report of the worker's current rest, once. Writes the row once: with the
 *  report's mail when it goes out, else as decided or still undecided. True when it went out now. */
function reconcileWorkerReport(
  db: OrchestrationDb,
  target: WorkerTurnStopDispatch,
  row: WorkerPresenceRow & { changed: boolean },
  deps: WorkerTurnStopReportDeps,
  endInferred = false,
  /** The coordinator should hear of it, but the report could not be written. */
  onUnsent?: () => void
): boolean {
  const dispatchId = workerTurnStopDispatchId(target)
  const write = (next: WorkerPresenceRow) => writeWorkerPresence(db, dispatchId, next)
  const keep = () => (row.changed && write(row), false)
  const decided = (mailCount: number | undefined): WorkerPresenceRow => ({
    ...row,
    report: null,
    reportedGeneration: row.generation,
    reportedMailCount: mailCount ?? row.reportedMailCount
  })
  const reportedGeneration = row.reportedGeneration ?? 0
  if (!row.report || row.presence === 'working' || reportedGeneration >= row.generation) {
    return keep()
  }
  const rest = parseRest(row.report)
  const live = rest && !isWorkerGone(rest.reason)
  if (live && db.workerStops.isWorkerStopRequested(dispatchId)) {
    return keep()
  }
  // Silence never proves a stop, so a wait on its own Run must not store one to report later.
  const waits = endInferred ? { ...deps, redirectedMailWaits: undefined } : deps
  const hold = live && isDeliberateRest(db, target, rest, waits)
  const mailboxes = hold && typeof hold === 'object' ? hold.mailboxes : undefined
  const mail = rest && coordinatorMailAtStop(db, dispatchId, rest, mailboxes)
  if (!rest || mail === 'woken') {
    // Retire only this generation. The new instruction still belongs to the next finish.
    write(decided(undefined))
    return false
  }
  if (rest.heldRunMail !== mail?.heldRunMail) {
    row.report = JSON.stringify({ ...rest, heldRunMail: mail?.heldRunMail })
    row.changed = true
  }
  if (hold && hold !== 'reported') {
    return keep()
  }
  const finishedMail = mail?.count
  if (
    hold === 'reported' ||
    (finishedMail !== undefined &&
      row.reportedMailCount !== null &&
      finishedMail <= row.reportedMailCount) ||
    reportedByEarlierBuild(db, target, rest, row, finishedMail)
  ) {
    write(decided(finishedMail))
    return false
  }
  if (endInferred) {
    return false
  }
  // A background wait is one fact however often a prompt interrupts it.
  const id =
    'approval' in rest && rest.approval
      ? approvalReportId(dispatchId, rest.approval.approvalId)
      : 'backgroundWait' in rest && rest.backgroundWait
        ? stopReportId(dispatchId, `background:${rest.backgroundWait.since}`)
        : row.fence?.startsWith('interrupted:') || isFailedLeadTurnFence(row.fence)
          ? stopReportId(dispatchId, row.fence)
          : (startOutcomeReportIdFor(db, target, rest) ??
            presenceReportId(dispatchId, row.generation))
  let settled = false
  let late = false
  const presenceNow = () => readWorkerPresence(db, dispatchId)
  const stored = () => {
    settled = true
    // A fallback move's mail lands later: settle the row only while it still holds this rest.
    const now = late ? presenceNow() : row
    if (now && now.generation === row.generation && now.report !== null) {
      write(
        late
          ? {
              ...now,
              report: null,
              reportedGeneration: row.generation,
              reportedMailCount: finishedMail ?? now.reportedMailCount
            }
          : decided(finishedMail)
      )
    }
  }
  const presence = {
    generation: row.generation,
    current: () => presenceNow()?.generation ?? null
  }
  const sent = sendWorkerReport(db, target, rest, id, deps, stored, presence)
  late = true
  // A send that failed rolled back what `stored` wrote, so the rest is still owed.
  if (!sent || !settled) {
    keep()
  }
  // A fallback move retries its own mail, so only a report nobody took is retried here.
  if (!sent) {
    onUnsent?.()
  }
  return sent
}

/** A build before the presence table may already have told the coordinator of this rest, by its own key.
 *  Looked up only until this Dispatch's first report here: after that the row knows. */
function reportedByEarlierBuild(
  db: OrchestrationDb,
  target: WorkerTurnStopDispatch,
  rest: StoredRest,
  row: { reportedGeneration: number | null; reportedMailCount: number | null },
  finishedMail: number | undefined
): boolean {
  const legacyKey =
    finishedMail !== undefined
      ? row.reportedMailCount === null && `finished:${finishedMail}`
      : !('approval' in rest && rest.approval) &&
        row.reportedGeneration === null &&
        rest.legacyStopKey
  if (!legacyKey) {
    return false
  }
  const dispatchId = workerTurnStopDispatchId(target)
  const id =
    finishedMail === undefined && rest.legacyReportId
      ? rest.legacyReportId
      : stopReportId(dispatchId, legacyKey)
  return target.kind === 'local'
    ? db.inbox.getMessageById(id) !== undefined
    : hasRelayedWorkerReport(db, dispatchId, id)
}

function parseRest(report: string): StoredRest | null {
  try {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only observeWorker writes this column, from a StoredRest.
    const rest = JSON.parse(report) as StoredRest
    return typeof rest?.from === 'string' && typeof rest.reason === 'string' ? rest : null
  } catch {
    return null
  }
}
