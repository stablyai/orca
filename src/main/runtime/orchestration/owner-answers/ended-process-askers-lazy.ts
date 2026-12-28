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

/** A command mark or a terminal listing may never tell of a hand-typed agent's end (a shell without
 *  integration, an Orca nobody lists terminals in), so while its answer waits unread its process is looked
 *  for again once a minute; a call within that minute is answered at its end. */
export function watchEndedProcessAskers(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb | null
): void {
  if (!db || db.isClosed) {
    return
  }
  let watch = lastListingRecheck.get(db)
  let wait = watch ? watch.at + LISTING_RECHECK_GAP_MS - performance.now() : 0
  if (!watch || wait <= 0) {
    clearTimeout(watch?.timer)
    try {
      if (!readUnreadAnswerAskers(db).some(isProcessAsker)) {
        return
      }
    } catch (error) {
      console.warn('[orchestration] failed to read unread answers', error)
      return
    }
    watch = { at: performance.now() }
    wait = LISTING_RECHECK_GAP_MS
    lastListingRecheck.set(db, watch)
    recheck(runtime, db, isProcessAsker)
  }
  const armed = watch
  armed.timer ??= setTimeout(() => {
    armed.timer = undefined
    watchEndedProcessAskers(runtime, db)
  }, wait).unref()
}
