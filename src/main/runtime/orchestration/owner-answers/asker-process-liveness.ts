import { readAgentProcess } from '#shared/agent-status/process/agent-process-presence-probe'
import type { OrchestrationDb } from '../db/orchestration-db'
import { orchestrationReader } from '../db/reader-worker/orchestration-reader-client'
import type { AnsweredAsker } from '../db/owner-messages/answered-askers-read'
import { withdrawAnswersOfGoneAskers } from '../db/owner-messages/owner-answer-withdrawal'
import { parseAskerProcess, type AskerProcess } from '../db/owner-messages/owner-message-rows'

export function ptyIdOfIncarnation(incarnation: string): string {
  return incarnation.slice(0, Math.max(0, incarnation.lastIndexOf(':')))
}

export async function askerProcessRuns(asker: AskerProcess): Promise<boolean | undefined> {
  const observed = await readAgentProcess(asker.pid).catch(() => null)
  if (!observed || observed.verdict === 'unverifiable') {
    return undefined
  }
  return observed.verdict === 'live' && !observed.zombie && observed.startTime === asker.start
}

type AskerFilter = (asker: AnsweredAsker) => boolean

const isProcessAsker: AskerFilter = (asker) => asker.asker_process !== null

async function endedAnswerMails(db: OrchestrationDb, which: AskerFilter): Promise<Set<string>> {
  const ended = new Set<string>()
  const askers = await orchestrationReader().read(db, 'unreadProcessAskers', {})
  for (const asker of askers.filter(which)) {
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
  void endedAnswerMails(db, which)
    .then((ended) => {
      if (ended.size > 0 && !db.isClosed) {
        withdrawAnswersOfGoneAskers(db, (asker) => ended.has(asker.mail_id))
      }
    })
    .catch((error) => console.warn('[orchestration] failed to recheck asking agents', error))
}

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

export function recheckEndedProcessAskers(db: OrchestrationDb | null): void {
  recheckAnswerAskers(db, isProcessAsker)
}
