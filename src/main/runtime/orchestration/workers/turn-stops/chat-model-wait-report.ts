import type { AgentJournalCursor } from '../../../../../shared/agent-session/journal/agent-session-journal-identity'
import { modelWaitToldAtHead } from '../../db/messages/model-wait-told'
import type { ChatModelWaitJournal } from './chat-model-wait-journal'
import { chatWorkerDispatches } from './chat-worker-error-escalation'
import { reportWorkerModelWait, type WorkerModelWaitNotice } from './worker-model-wait-report'
import type { WorkerTurnStopReportDeps } from './worker-turn-stop-report'

/** True once every open worker Dispatch on the chat has the notice in mail, or needs none. With
 *  `fence`, a Dispatch already told at the notice's journal head needs none. */
export function reportChatModelWait(
  deps: WorkerTurnStopReportDeps,
  sessionId: string,
  notice: Omit<WorkerModelWaitNotice, 'from'>,
  fence: boolean
): boolean {
  try {
    const db = deps.getDb()
    if (!db) {
      return false
    }
    let sent = true
    for (const { dispatch, from } of chatWorkerDispatches(sessionId, db)) {
      if (
        fence &&
        notice.journalHead &&
        modelWaitToldAtHead(db, dispatch.run_id, dispatch.id, notice.journalHead)
      ) {
        continue
      }
      sent =
        reportWorkerModelWait(db, { kind: 'local', dispatch }, { ...notice, from }, deps) && sent
    }
    return sent
  } catch (error) {
    console.warn('[orchestration] chat model-wait report failed', sessionId, error)
    return false
  }
}

/** The journal's head, or null when the read fails or doesn't answer in time: a wake never waits on it. */
export function readJournalHead(
  journal: ChatModelWaitJournal,
  sessionId: string,
  setTimer: (run: () => void, delayMs: number) => () => void,
  deadlineMs: number
): Promise<AgentJournalCursor | null> {
  let cancel = () => {}
  const deadline = new Promise<null>((resolve) => {
    cancel = setTimer(() => resolve(null), deadlineMs)
  })
  const read = journal.head(sessionId).catch((error: unknown) => {
    console.warn('[orchestration] reading a chat journal head failed', sessionId, error)
    return null
  })
  return Promise.race([read, deadline]).finally(cancel)
}
