import type { AgentJournalCursor } from '../../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { ChatModelWaitJournal } from './chat-model-wait-journal'
import { chatWorkerDispatches } from './chat-worker-error-escalation'
import { reportWorkerModelWait, type WorkerModelWaitNotice } from './worker-model-wait-report'
import type { WorkerTurnStopReportDeps } from './worker-turn-stop-report'

/** True once every open worker Dispatch on the chat has the notice in mail, or needs none. */
export function reportChatModelWait(
  deps: WorkerTurnStopReportDeps,
  sessionId: string,
  notice: Omit<WorkerModelWaitNotice, 'from'>
): boolean {
  try {
    const db = deps.getDb()
    if (!db) {
      return false
    }
    let sent = true
    for (const { dispatch, from } of chatWorkerDispatches(sessionId, db)) {
      sent =
        reportWorkerModelWait(db, { kind: 'local', dispatch }, { ...notice, from }, deps) && sent
    }
    return sent
  } catch (error) {
    console.warn('[orchestration] chat model-wait report failed', sessionId, error)
    return false
  }
}

/** The journal's head, or null when it fails or doesn't answer in time: a wake never waits on it.
 *  A read that outlives its deadline isn't started again while it is out. */
export function readJournalHead(
  journal: ChatModelWaitJournal,
  sessionId: string,
  slot: { headRead?: Promise<AgentJournalCursor | null> },
  setTimer: (run: () => void, delayMs: number) => () => void,
  deadlineMs: number
): Promise<AgentJournalCursor | null> {
  if (!slot.headRead) {
    const read = journal.head(sessionId).catch((error: unknown) => {
      console.warn('[orchestration] reading a chat journal head failed', sessionId, error)
      return null
    })
    slot.headRead = read
    void read.finally(() => {
      if (slot.headRead === read) {
        slot.headRead = undefined
      }
    })
  }
  let cancel = () => {}
  const deadline = new Promise<null>((resolve) => {
    cancel = setTimer(() => resolve(null), deadlineMs)
  })
  return Promise.race([slot.headRead, deadline]).finally(cancel)
}
