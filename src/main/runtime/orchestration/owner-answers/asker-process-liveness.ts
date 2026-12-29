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

async function endedAnswerMails(askers: readonly AnsweredAsker[]): Promise<Set<string>> {
  const ended = new Set<string>()
  for (const asker of askers) {
    const process = parseAskerProcess(asker.asker_process)
    if (process && (await askerProcessRuns(process)) === false) {
      ended.add(asker.mail_id)
    }
  }
  return ended
}

function recheckAnswerAskers(db: OrchestrationDb | null, which: AskerFilter): void {
  if (!db || db.isClosed) {
    return
  }
  try {
    const askers = readUnreadAnswerAskers(db).filter(which)
    if (askers.length === 0) {
      return
    }
    void endedAnswerMails(askers)
      .then((ended) => {
        if (ended.size > 0 && !db.isClosed) {
          withdrawAnswersOfGoneAskers(db, (asker) => ended.has(asker.mail_id))
        }
      })
      .catch((error) => console.warn('[orchestration] failed to recheck asking agents', error))
  } catch (error) {
    console.warn('[orchestration] failed to read unread answers', error)
  }
}

/** `exited`: the terminal's own process is proven gone, with every agent in it. */
export function takeBackAnswersOfFinishedTerminal(
  db: OrchestrationDb | null,
  ptyId: string,
  exited: boolean
): void {
  const which: AskerFilter = (asker) =>
    isProcessAsker(asker) &&
    asker.asker_incarnation !== null &&
    ptyIdOfIncarnation(asker.asker_incarnation) === ptyId
  if (!exited) {
    recheckAnswerAskers(db, which)
    return
  }
  try {
    if (db && !db.isClosed) {
      withdrawAnswersOfGoneAskers(db, which)
    }
  } catch (error) {
    console.warn('[orchestration] failed to take back answers of a finished terminal', error)
  }
}

/** A shell without command marks never says that an agent in it ended. */
export function recheckEndedProcessAskers(db: OrchestrationDb | null): void {
  recheckAnswerAskers(db, isProcessAsker)
}
