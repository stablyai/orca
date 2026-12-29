import { readAgentProcess } from '#shared/agent-status/process/agent-process-presence-probe'
import type { OrchestrationDb } from '../db/orchestration-db'
import {
  readUnreadAnswerAskers,
  withdrawAnswersOfGoneAskers,
  type AnsweredAsker
} from '../db/owner-messages/owner-answer-withdrawal'
import { parseAskerProcess, type AskerProcess } from '../db/owner-messages/owner-message-rows'

export function ptyIdOfIncarnation(incarnation: string): string {
  return incarnation.slice(0, Math.max(0, incarnation.lastIndexOf(':')))
}

/** Undefined when the process cannot be read. */
export async function askerProcessRuns(asker: AskerProcess): Promise<boolean | undefined> {
  const observed = await readAgentProcess(asker.pid).catch(() => null)
  if (!observed || observed.verdict === 'unverifiable') {
    return undefined
  }
  return observed.verdict === 'live' && !observed.zombie && observed.startTime === asker.start
}

type AskerFilter = (asker: AnsweredAsker) => boolean

const isProcessAsker: AskerFilter = (asker) => asker.asker_process !== null

async function takeBackAnswersOfEndedProcessAskers(
  db: OrchestrationDb,
  which: AskerFilter
): Promise<void> {
  const ended = new Set<string>()
  for (const asker of readUnreadAnswerAskers(db).filter(which)) {
    const process = parseAskerProcess(asker.asker_process)
    if (process && (await askerProcessRuns(process)) === false) {
      ended.add(asker.mail_id)
    }
  }
  if (ended.size > 0 && !db.isClosed) {
    withdrawAnswersOfGoneAskers(db, (asker) => ended.has(asker.mail_id))
  }
}

function recheck(db: OrchestrationDb, which: AskerFilter): void {
  void takeBackAnswersOfEndedProcessAskers(db, which).catch((error) =>
    console.warn('[orchestration] failed to recheck asking agents', error)
  )
}

/** `exited`: the terminal's own process is proven gone, with every agent in it. */
export function takeBackAnswersOfFinishedTerminal(
  db: OrchestrationDb | null,
  ptyId: string,
  exited: boolean
): void {
  if (!db || db.isClosed) {
    return
  }
  const which: AskerFilter = (asker) =>
    isProcessAsker(asker) &&
    asker.asker_incarnation !== null &&
    ptyIdOfIncarnation(asker.asker_incarnation) === ptyId
  try {
    if (exited) {
      withdrawAnswersOfGoneAskers(db, which)
    } else if (readUnreadAnswerAskers(db).some(which)) {
      recheck(db, which)
    }
  } catch (error) {
    console.warn('[orchestration] failed to take back answers of a finished terminal', error)
  }
}

/** A shell without command marks never says that an agent in it ended. */
export function recheckEndedProcessAskers(db: OrchestrationDb | null): void {
  if (!db || db.isClosed) {
    return
  }
  try {
    if (readUnreadAnswerAskers(db).some(isProcessAsker)) {
      recheck(db, isProcessAsker)
    }
  } catch (error) {
    console.warn('[orchestration] failed to read unread answers', error)
  }
}
