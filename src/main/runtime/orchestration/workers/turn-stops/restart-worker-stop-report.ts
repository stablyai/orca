// A worker whose turn ended while Orca was down, or whose chat the run that just ended cut and Orca did
// not continue, raised no live edge. One pass at startup observes each as a live edge would: a terminal
// as its live stop, so a rest already reported is not reported again, and a chat as the restart left it.
// Other chats are not opened.

import type { StructuredAgentSessionLaunchContinuation } from '../../../agent-session/lifecycle/structured-agent-session-launch-continuation'
import { sameJournalCursor } from '../../../../native-chat/agent-session-journal/replay/journal-cursor'
import type { AgentSessionJournal } from '../../../../native-chat/agent-session-journal/store/journal-store'
import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { crashCutResumeMarker } from '../../../../native-chat/agent-session-wire/recovery/structured-agent-session-crash-cut-marker'
import { restartCutOfMarker } from '../../../../native-chat/agent-session-wire/recovery/structured-agent-session-restart-witnesses'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { StructuredAgentSessionRestartCut } from '../../../../native-chat/agent-session-wire/recovery/structured-agent-session-restart-resume-contract'
import { PrioritySemaphore } from '#shared/concurrency/priority-semaphore'
import {
  reportSavedInterruption,
  type RestartWorkerChats,
  pairedChatWorker
} from './interrupted-chat-worker'
import { reportChatWorkerClosedByUser, settleStoppedChatWorker } from './chat-worker-provider-death'
import { sessionIdFromStructuredWorkerIncarnation } from '../../terminal-authority/structured-sessions/structured-worker-incarnation'
import { chatWorkerDispatches } from './chat-worker-error-escalation'
import type { WorkerTurnStopReportDeps } from './worker-turn-stop-report'
import { observeWorker, reconsiderWorkerRest } from './worker-presence-report'
import {
  listUndecidedWorkerRests,
  readWorkerPresence,
  recordUndecidedGoneWorker
} from '../../db/worker-presence/worker-presence-store'
import {
  armPendingGoneReportRetry,
  isWorkerStartOrStopUndecided
} from '../lifecycle/worker-exit-observation'
import { isStopStrandedByAnotherRuntime } from '../../db/worker-dispatch/worker-awaiting-agent-stage'
import type { DispatchContextRow, WorkerDispatchRow } from '../../db/orchestration-records'

export type RestartWorkerStopReportDeps = {
  runtimeId?: string
  db: OrchestrationDb
  reportDeps: WorkerTurnStopReportDeps
  /** A terminal worker's pane at rest, reported as its live stop would have been. */
  reportRestingPane: (paneKey: string) => Promise<void>
  /** A start whose turn was never seen begin, or that the restart cut, reported once. */
  reportUnconfirmedStart: (dispatchId: string) => Promise<void>
  /** Re-arms the notice of a recorded background wait from its turn end; others are left alone.
   *  Returns the report of a wait whose agent may be gone, for the Dispatch's own visit. */
  armBackgroundWait?: (dispatchId: string) => (() => Promise<void>) | undefined
  /** No timer outlives a restart: a held chat worker's stall deadline is armed again. */
  armUsageLimitStall?: (dispatchId: string) => void
  /** The open Dispatches could not be listed for that: they are listed and armed again later. */
  armUsageLimitStallsLater?: () => void
  /** A terminal worker resuming after the restart reports for itself once it runs again. */
  resuming?: (dispatchId: string) => boolean
  /** Opens a chat so its status is read from its journal; null when this host runs no chats. */
  chats: RestartWorkerChats | null
}

const CUT_BY: Record<StructuredAgentSessionRestartCut['cause'], string> = {
  crash: 'Orca crashed during its turn',
  quit: 'Orca quit during its turn',
  update: 'Orca restarted to update during its turn',
  move: 'Orca stopped its turn to move the chat'
}

export function openDispatchIds(db: OrchestrationDb): string[] {
  return db.db
    .prepare("SELECT id FROM dispatch_contexts WHERE status IN ('pending', 'dispatched')")
    .all()
    .flatMap((row) => (typeof row.id === 'string' ? [row.id] : []))
}

type CutChatReport = {
  deps: RestartWorkerStopReportDeps
  chats: NonNullable<RestartWorkerStopReportDeps['chats']>
  dispatchId: string
  sessionId: string
  root: string
  offered: ReadonlyMap<string, StructuredAgentSessionRestartCut>
  /** The worker's generation before the offers were read. */
  seen: number | undefined
  remote: boolean
}

/** A chat worker Orca did not continue: reported as the restart left it, never as an idle finish. */
async function reportCutChat({
  deps,
  chats,
  dispatchId,
  sessionId,
  root,
  offered,
  seen,
  remote
}: CutChatReport): Promise<void> {
  if (await chats.startRetryResult?.(sessionId)) {
    return
  }
  await chats.open(sessionId)
  const cut = chats.cutByLastRun.has(sessionId) ? await chats.cutOf(sessionId, offered) : null
  const turnId = cut ? undefined : await chats.stoppedTurn?.(sessionId)
  if ((!cut && !turnId) || (cut && remote)) {
    return
  }
  // A turn or rest observed since the offers were read supersedes the cut.
  const presence = readWorkerPresence(deps.db, dispatchId)
  if (presence?.generation !== seen) {
    return
  }
  if (!cut) {
    if (turnId) {
      reportSavedInterruption(deps, { dispatchId, root, sessionId, turnId, presence, remote })
    }
    return
  }
  const worker = [
    ...chatWorkerDispatches(sessionId, deps.db),
    ...chatWorkerDispatches(root, deps.db)
  ].find((entry) => entry.dispatch.id === dispatchId)
  if (!worker) {
    return
  }
  reportWorkerCut(deps, worker, sessionId, cut, chats.lastOutput(sessionId))
}

/** A daemon can confirm an exit after the startup scan, even on a later retry with no offer. */
export async function reportKeptWorkerExit(
  reportDeps: WorkerTurnStopReportDeps,
  launch: Promise<StructuredAgentSessionLaunchContinuation>,
  sessionId: string,
  fence: number,
  journal: AgentSessionJournal
): Promise<void> {
  const host = getStructuredAgentSessionHost()
  const db = reportDeps.getDb()
  if (!host || !db || host.reads.agentRunning(sessionId)) {
    return
  }
  const { store } = host.deps
  const record = store.getRecord(sessionId)
  const crashedRuntime = store.replacedRuntime(sessionId)?.runtime
  if (!record || !crashedRuntime || record.lease.runtimeFence !== fence) {
    return
  }
  const seen = new Set(chatWorkerDispatches(sessionId, db).map(({ dispatch }) => dispatch.id))
  if (!seen.size || !(await launch).automatic || journal.isClosed) {
    return
  }
  const cut = await journal.reads.restartCut()
  const marker = crashCutResumeMarker({
    sessionId,
    record,
    crashedRuntime,
    settledSince: Math.trunc(performance.timeOrigin),
    cut
  })
  if (!marker || marker.exitUnproven || marker.activity?.state === 'done') {
    return
  }
  const restartCut = restartCutOfMarker(marker)
  let offered = false
  if (restartCut.waitingOnPerson) {
    const { goneCut } = await launch
    await goneCut
    offered = await host.restartResume.offeredCuts().then(
      (cuts) => cuts.has(sessionId),
      () => false
    )
  }
  // A coordinator that knows of the prompt hears nothing while an offer is open; dismissing it reports.
  const cancelledPrompts = new Set(
    offered ? [] : cut.recovered.map(({ itemId }) => `prompt:${itemId}`)
  )
  if (
    journal.isClosed ||
    !sameJournalCursor(journal.cursor(), cut.cursor) ||
    getStructuredAgentSessionHost() !== host ||
    reportDeps.getDb() !== db ||
    store.isSessionExplicitlyClosed(sessionId) ||
    host.reads.agentRunning(sessionId) ||
    store.getRecord(sessionId)?.lease.runtimeFence !== fence
  ) {
    return
  }
  for (const worker of chatWorkerDispatches(sessionId, db)) {
    const id = worker.dispatch.id
    if (
      !seen.has(id) ||
      isWorkerStartOrStopUndecided(db.workerDispatches.getWorkerDispatch(id)?.state)
    ) {
      continue
    }
    reportWorkerCut(
      { db, reportDeps, onlyIfWorkingOr: cancelledPrompts },
      worker,
      sessionId,
      // Without the agent or an offer, nothing is left to answer.
      offered ? restartCut : { ...restartCut, waitingOnPerson: undefined },
      host.readStatusSummary(sessionId)?.lastAssistantMessage
    )
  }
}

type CutReportDeps = Pick<RestartWorkerStopReportDeps, 'db' | 'reportDeps'> & {
  onlyIfWorkingOr?: ReadonlySet<string>
}

function reportWorkerCut(
  deps: CutReportDeps,
  worker: ReturnType<typeof chatWorkerDispatches>[number],
  sessionId: string,
  cut: StructuredAgentSessionRestartCut,
  lastOutput: string | undefined
): void {
  const target = { kind: 'local' as const, dispatch: worker.dispatch }
  if (cut.waitingOnPerson) {
    // A rest of its own: the restart cancelled the prompt its live report said to wait on.
    const fence = `restart-prompt:${cut.turnId}`
    observeWorker(
      deps.db,
      target,
      {
        presence: 'at-rest',
        fence,
        legacyStopKey: fence,
        rest: { from: worker.from, reason: 'needs-input', lastOutput }
      },
      deps.reportDeps,
      deps.onlyIfWorkingOr
    )
    return
  }
  observeCutWorkerGone(deps, target, sessionId, cut, {
    from: worker.from,
    cause: `${CUT_BY[cut.cause]}; its chat is kept and can be continued`,
    lastOutput
  })
}

/** The cut ended the worker's provider; mail starts its chat again. A startup report and a dismissal
 *  of the same cut are one fact. */
function observeCutWorkerGone(
  deps: CutReportDeps,
  target: { kind: 'local'; dispatch: DispatchContextRow },
  sessionId: string,
  cut: StructuredAgentSessionRestartCut,
  gone: { from: string; cause: string; lastOutput: string | undefined }
): void {
  const fence = `cut:${sessionId}:${cut.turnId}`
  let sent = false
  try {
    sent = observeWorker(
      deps.db,
      target,
      {
        presence: 'gone',
        fence,
        legacyStopKey: fence,
        // An agent a crash may have left running, or that may have taken its continuation, is not known
        // to have exited, and mail could start a second one beside it.
        gone:
          cut.exitUnproven || cut.continuationUnconfirmed
            ? { ...gone, reason: 'lost', cause: `${gone.cause}; its agent may still be running` }
            : { ...gone, reason: 'exited', restartsOnMail: true }
      },
      deps.reportDeps,
      deps.onlyIfWorkingOr
    )
  } finally {
    if (!sent) {
      armPendingGoneReportRetry(deps.db, target.dispatch.id, deps.reportDeps)
    }
  }
}

/** A person dismissed these chats' restart offers: their work is abandoned, so each worker's
 *  coordinator is told once, as the same fact a startup report of that cut observed. */
export function reportDismissedCutWorkers(
  deps: Pick<RestartWorkerStopReportDeps, 'db' | 'reportDeps'> & {
    lastOutput: (sessionId: string) => string | undefined
  },
  dismissed: readonly { sessionId: string; cut: StructuredAgentSessionRestartCut }[]
): void {
  for (const { sessionId, cut } of dismissed) {
    for (const worker of chatWorkerDispatches(sessionId, deps.db)) {
      observeCutWorkerGone(deps, { kind: 'local', dispatch: worker.dispatch }, sessionId, cut, {
        from: worker.from,
        cause: cut.continuationUnconfirmed
          ? `${CUT_BY[cut.cause]}; Orca asked its agent to continue but never saw it start, and its restart offer was dismissed`
          : `${CUT_BY[cut.cause]}, and its restart offer was dismissed`,
        lastOutput: deps.lastOutput(sessionId)
      })
    }
  }
}

/** Reads a running worker's missed close; none while its restart offer is unread or undecided. */
function missedCloseFence(
  chats: RestartWorkerChats | null,
  dispatch: DispatchContextRow,
  state: WorkerDispatchRow['state'] | undefined,
  awaitingDecision: ReadonlySet<string> | null
): RestartWorkerChats['closedFence'] {
  const sessionId = dispatch.assignee_orca_session_id
  return sessionId &&
    state === 'ready' &&
    awaitingDecision?.has(sessionId) === false &&
    sessionIdFromStructuredWorkerIncarnation(dispatch.process_incarnation) === sessionId
    ? chats?.closedFence
    : undefined
}

function sameAssignee(current: DispatchContextRow, seen: DispatchContextRow): boolean {
  return (
    current.assignee_handle === seen.assignee_handle &&
    current.assignee_pane_key === seen.assignee_pane_key &&
    current.process_incarnation === seen.process_incarnation &&
    current.assignee_orca_session_id === seen.assignee_orca_session_id
  )
}

/** A stop whose outcome no runtime will report any more; this runtime's own in-flight stop will. */
function isStopLeftUndecided(worker: WorkerDispatchRow | undefined, runtimeId: string): boolean {
  return (
    worker !== undefined &&
    (worker.state === 'stop_unknown' || isStopStrandedByAnotherRuntime(worker, runtimeId))
  )
}

/** Settles a chat worker's undecided stop once its agent is proven gone. */
async function settleLeftStop(
  { db, chats, runtimeId, reportDeps, resuming }: RestartWorkerStopReportDeps,
  dispatch: DispatchContextRow
): Promise<void> {
  const sessionId = dispatch.assignee_orca_session_id
  if (
    !runtimeId ||
    !sessionId ||
    sessionIdFromStructuredWorkerIncarnation(dispatch.process_incarnation) !== sessionId ||
    !isStopLeftUndecided(db.workerDispatches.getWorkerDispatch(dispatch.id), runtimeId) ||
    db.federatedDispatches.getFederatedDispatch(dispatch.id)
  ) {
    return
  }
  const stillExited = await chats?.exitedRun?.(sessionId)
  const current = db.dispatches.getDispatchContextById(dispatch.id)
  if (
    !stillExited?.() ||
    !current ||
    !sameAssignee(current, dispatch) ||
    !isStopLeftUndecided(db.workerDispatches.getWorkerDispatch(dispatch.id), runtimeId) ||
    resuming?.(dispatch.id)
  ) {
    return
  }
  settleStoppedChatWorker(db, current, runtimeId, reportDeps)
}

export async function reportWorkerStopsAcrossRestart(
  deps: RestartWorkerStopReportDeps
): Promise<void> {
  const { db, chats } = deps
  // Visits run side by side, and each Dispatch's own wait only on its visit: one pane's screen read
  // must not hold back another worker's report.
  const visits = new Map<string, Promise<void>>()
  const visit = (dispatchId: string, run: () => Promise<void> | void): void => {
    const previous = visits.get(dispatchId) ?? Promise.resolve()
    visits.set(
      dispatchId,
      previous.then(run).catch((error: unknown) => {
        console.warn(
          '[orchestration] reporting a worker stopped across a restart failed',
          dispatchId,
          error
        )
      })
    )
  }
  const extraChatChecks = new PrioritySemaphore(4)
  // Armed first, each on its own, so no later read failing here strands a held worker's reminder.
  let initialDispatchIds: string[]
  try {
    initialDispatchIds = openDispatchIds(db)
    initialDispatchIds.forEach((dispatchId) => deps.armUsageLimitStall?.(dispatchId))
  } catch (error) {
    deps.armUsageLimitStallsLater?.()
    throw error
  }
  // Fenced before the offers are read: a continuation that starts during the read supersedes its cut.
  const seen = new Map(initialDispatchIds.map((id) => [id, readWorkerPresence(db, id)] as const))
  // A failed read here must not cost this server's own workers their reports: it is thrown after them.
  let paired: ReturnType<typeof readyRemoteWorkers> = []
  let pairedFailure: { error: unknown } | undefined
  try {
    paired = readyRemoteWorkers(db)
  } catch (error) {
    pairedFailure = { error }
  }
  // Unread offers leave every chat to a person; terminals are decided all the same.
  const offered = chats
    ? await chats.offeredCuts().catch((error: unknown) => {
        console.warn('[orchestration] reading restart offers failed', error)
        return null
      })
    : new Map<string, StructuredAgentSessionRestartCut>()
  const root = (sessionId: string) => chats?.lineageRoot(sessionId) ?? sessionId
  // A Dispatch names its chat's /clear root; the cut names the successor that ran.
  const cutsByRoot = new Map<string, string[]>()
  for (const sessionId of chats?.cutByLastRun ?? []) {
    cutsByRoot.set(root(sessionId), [...(cutsByRoot.get(root(sessionId)) ?? []), sessionId])
  }
  const visitChats = (id: string, rootId: string, remote: boolean, pairedGeneration?: number) => {
    if (!chats || !offered) {
      return
    }
    const before = seen.get(id)
    const generation = remote ? pairedGeneration : before?.generation
    const cuts = cutsByRoot.get(rootId)
    const checkRest = remote || before?.presence === 'working'
    if (!cuts && (!chats.stoppedTurn || !checkRest || awaitingDecision?.has(rootId))) {
      return
    }
    for (const cut of cuts ?? [undefined]) {
      visit(id, async () => {
        // Local cuts already visited at launch must never queue behind the extra journal checks.
        const release = remote || cut === undefined ? await extraChatChecks.acquire(0) : undefined
        try {
          const chat = cut ?? (await chats.releasedChat?.(rootId))
          if (chat) {
            await reportCutChat({
              deps,
              chats,
              dispatchId: id,
              sessionId: chat,
              root: rootId,
              offered,
              seen: generation,
              remote
            })
          }
        } finally {
          release?.()
        }
      })
    }
  }
  // A chat whose cut still waits on a person's decision stays silent until that person acts.
  const awaitingDecision = offered && new Set([...offered.keys()].map(root))
  for (const dispatchId of openDispatchIds(db)) {
    // Re-read: an earlier report, a worker's own report or the terminal sweep may have closed it.
    const dispatch = db.dispatches.getDispatchContextById(dispatchId)
    if (!dispatch || (dispatch.status !== 'pending' && dispatch.status !== 'dispatched')) {
      continue
    }
    const state = db.workerDispatches.getWorkerDispatch(dispatchId)?.state
    // No receipt outlives a restart: a start still undecided is decided now, as its live report would be.
    if (state === 'starting' || state === 'start_unknown') {
      visit(dispatchId, async () => {
        try {
          await deps.reportUnconfirmedStart(dispatchId)
        } finally {
          armPendingGoneReportRetry(db, dispatchId, deps.reportDeps)
        }
      })
      continue
    }
    // A stop its coordinator asked for is no news, nor is a worker resuming after the restart.
    if (isWorkerStartOrStopUndecided(state) || deps.resuming?.(dispatchId)) {
      visit(dispatchId, () => settleLeftStop(deps, dispatch))
      continue
    }
    const sessionId = dispatch.assignee_orca_session_id
    const paneKey = dispatch.assignee_pane_key
    if (!sessionId) {
      if (paneKey) {
        visit(dispatchId, () => deps.reportRestingPane(paneKey))
      }
      continue
    }
    // A close can commit just before the runtime exits without delivering the tab-hidden event.
    const closedFence = missedCloseFence(chats, dispatch, state, awaitingDecision)
    if (closedFence && seen.has(dispatchId)) {
      visit(dispatchId, async () => {
        const { runtimeId } = deps
        const fence = await closedFence(sessionId)
        if (!runtimeId || fence === undefined) {
          return
        }
        const current = db.dispatches.getDispatchContextById(dispatchId)
        const presence = readWorkerPresence(db, dispatchId)
        if (
          !current ||
          !sameAssignee(current, dispatch) ||
          presence?.generation !== seen.get(dispatchId)?.generation ||
          presence?.presence === 'prompt' ||
          deps.resuming?.(dispatchId) ||
          deps.reportDeps.chatWaitsOnBackground?.(sessionId) ||
          deps.reportDeps.chatRunsInTurnBackgroundCommand?.(sessionId) ||
          db.workerDispatches.getWorkerDispatch(dispatchId)?.state !== 'ready'
        ) {
          return
        }
        reportChatWorkerClosedByUser({ sessionId, fence, dispatchId }, runtimeId, deps.reportDeps)
      })
    }
    visitChats(dispatchId, sessionId, false)
  }
  // A paired server's worker has only its attachment here.
  if (pairedFailure) {
    throw pairedFailure.error
  }
  for (const { dispatchId, paneKey } of paired) {
    visit(dispatchId, () => deps.reportRestingPane(paneKey))
  }
  // No wait for mail outlives a restart, so none holds back a rest any more.
  for (const dispatchId of listUndecidedWorkerRests(db)) {
    if (deps.resuming?.(dispatchId)) {
      continue
    }
    const pending = readWorkerPresence(db, dispatchId)
    const pendingGone = pending?.presence === 'gone' && pending.report !== null
    if (pendingGone) {
      recordUndecidedGoneWorker(db, dispatchId)
    }
    const reportLostWait = deps.armBackgroundWait?.(dispatchId)
    const session = db.dispatches.getDispatchContextById(dispatchId)?.assignee_orca_session_id
    if (!session || (awaitingDecision && !awaitingDecision.has(session))) {
      visit(dispatchId, async () => {
        await reportLostWait?.()
        let sent = false
        try {
          sent = reconsiderWorkerRest(db, dispatchId, deps.reportDeps)
        } finally {
          if (!sent && pendingGone) {
            armPendingGoneReportRetry(db, dispatchId, deps.reportDeps)
          }
        }
        // An escalation that goes out only now promises a continue too.
        deps.armUsageLimitStall?.(dispatchId)
      })
    }
  }
  // Last in each Dispatch's order: a report already owed never waits for a permit.
  for (const { dispatchId, sessionId, generation } of paired) {
    if (sessionId && chats?.stoppedTurn) {
      visitChats(dispatchId, sessionId, true, generation)
    }
  }
  await Promise.all(visits.values())
}

/** Workers on this paired server that are running, not starting or being stopped. */
function readyRemoteWorkers(db: OrchestrationDb) {
  return db.db
    .prepare(
      `SELECT dispatch_id, pane_key, process_incarnation,
              (SELECT generation FROM worker_presence WHERE dispatch_id = remote_dispatch_attachments.dispatch_id) AS generation
         FROM remote_dispatch_attachments
        WHERE state = 'ready' AND pane_key IS NOT NULL`
    )
    .all()
    .flatMap(pairedChatWorker)
}
