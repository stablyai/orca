import { isOrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
import { canonicalOrcaSessionId } from '../../addressing/session-lineage/canonical-orca-session-id'
import { dispatchReadsMail } from '../../db/dispatch-mailbox-selection'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { OrchestrationError } from '../../orchestration-error'
import { workerStartOptions } from './worker-launch-observation'

/** Whether that worker was ordered without GitHub, by the Orca its bot lives on. */
export function dispatchWithoutGitHub(
  db: Pick<OrchestrationDb, 'workerDispatches'>,
  dispatchId: string | null | undefined
): boolean {
  const worker = dispatchId ? db.workerDispatches.getWorkerDispatch(dispatchId) : undefined
  return worker !== undefined && workerStartOptions(worker.start_options).withoutGitHub === true
}

/** Only a chat asks for its worker's record each time its agent starts; a terminal would use the
 *  computer's sign-in. */
export const needsChat = (agent: string | undefined): OrchestrationError =>
  new OrchestrationError(
    'worker_agent_unavailable',
    `This bot's workers have to run as chats there, and ${agent ?? 'this agent'} can't. Start the worker with another agent, such as claude or codex.`
  )

// Such workers' chats whose agent last started after the task, as their person's.
const personsChats = new Set<string>()

export const isPersonsChat = (sessionId: string): boolean => personsChats.has(sessionId)

/** Whether the agent of a chat that starts now is such a worker's, whose task is still open; after that
 *  the chat is its person's. */
export function chatStartsWithoutGitHub(db: OrchestrationDb, sessionId: string): boolean {
  const id = isOrcaSessionId(sessionId)
    ? db.dispatchBriefs.workerChatDispatch(canonicalOrcaSessionId(sessionId))
    : null
  const dispatch = id ? db.dispatches.getDispatchContextById(id) : undefined
  if (dispatch === undefined || !dispatchWithoutGitHub(db, id)) {
    return false
  }
  const isPersons = !dispatchReadsMail(dispatch)
  personsChats[isPersons ? 'add' : 'delete'](sessionId)
  return !isPersons
}
