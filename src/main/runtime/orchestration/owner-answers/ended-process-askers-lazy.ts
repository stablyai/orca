// Notices when an agent typed by hand into a terminal may have ended, and has its unread answers taken back.
// Free unless such an answer waits: most calls end at one indexed read.
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { OrchestrationDb } from '../db/orchestration-db'
import {
  readUnreadAnswerAskers,
  withdrawAnswersOfGoneAskers,
  type AnsweredAsker
} from '../db/owner-messages/owner-answer-withdrawal'
import { AGENT_PROCESS_MARK_PREFIX } from '../terminal-authority/asking-agent-confirmation'

export type ProcessAskerFilter = (asker: AnsweredAsker) => boolean

const isProcessAsker: ProcessAskerFilter = (asker) =>
  asker.asker_launch_hash?.startsWith(AGENT_PROCESS_MARK_PREFIX) === true

const askedFrom =
  (ptyId: string): ProcessAskerFilter =>
  (asker) =>
    isProcessAsker(asker) && asker.asker_incarnation?.startsWith(`${ptyId}:`) === true

/** A phone lists terminals every few seconds, and each recheck reads the whole process table. */
const LISTING_RECHECK_GAP_MS = 60_000
const lastListingRecheck = new WeakMap<OrchestrationDb, number>()

function recheck(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  which: ProcessAskerFilter
): void {
  void import('../../rpc/methods/owner-messages/ended-process-askers')
    .then(({ takeBackAnswersOfEndedProcessAskers }) =>
      takeBackAnswersOfEndedProcessAskers(runtime, db, which)
    )
    .catch((error) => console.warn('[orchestration] failed to recheck asking agents', error))
}

/** A command in the terminal finished, or (`exited`) the terminal itself, and every agent in it with it. */
export function takeBackAnswersOfFinishedTerminal(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb | null,
  ptyId: string,
  exited: boolean
): void {
  if (!db || db.isClosed) {
    return
  }
  try {
    const which = askedFrom(ptyId)
    if (exited) {
      withdrawAnswersOfGoneAskers(db, which)
    } else if (readUnreadAnswerAskers(db).some(which)) {
      recheck(runtime, db, which)
    }
  } catch (error) {
    console.warn('[orchestration] failed to take back answers of a finished terminal', error)
  }
}

/** The terminals were listed: agents whose end no command mark told of are looked for, at most once a minute. */
export function takeBackAnswersOfEndedProcessAskersAfterListing(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb | null
): void {
  if (!db || Date.now() - (lastListingRecheck.get(db) ?? 0) < LISTING_RECHECK_GAP_MS) {
    return
  }
  try {
    if (readUnreadAnswerAskers(db).some(isProcessAsker)) {
      lastListingRecheck.set(db, Date.now())
      recheck(runtime, db, isProcessAsker)
    }
  } catch (error) {
    console.warn('[orchestration] failed to read unread answers', error)
  }
}
