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
const lastListingRecheck = new WeakMap<
  OrchestrationDb,
  { at: number; timer?: ReturnType<typeof setTimeout> }
>()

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

/** A command in the terminal finished; `exited`: the terminal's process is proven gone, with every agent in it. */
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

/** The terminals were listed: agents whose end no command mark told of are looked for, at most once a
 *  minute; a listing within that minute is answered at its end. */
export function takeBackAnswersOfEndedProcessAskersAfterListing(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb | null
): void {
  if (!db || db.isClosed) {
    return
  }
  const last = lastListingRecheck.get(db)
  const wait = last ? last.at + LISTING_RECHECK_GAP_MS - performance.now() : 0
  if (last && wait > 0) {
    last.timer ??= setTimeout(() => {
      last.timer = undefined
      takeBackAnswersOfEndedProcessAskersAfterListing(runtime, db)
    }, wait).unref()
    return
  }
  clearTimeout(last?.timer)
  try {
    if (readUnreadAnswerAskers(db).some(isProcessAsker)) {
      lastListingRecheck.set(db, { at: performance.now() })
      recheck(runtime, db, isProcessAsker)
    }
  } catch (error) {
    console.warn('[orchestration] failed to read unread answers', error)
  }
}
