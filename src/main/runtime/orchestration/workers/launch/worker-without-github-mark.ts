import { ACP_LAUNCH_SPECS } from '../../../../agent-acp/acp-launch-registry'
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

/** Only a chat's agent is given its environment at each start, and one whose chats share one process for
 *  their commands has one for all of them. */
export const keepsGitHubApart = (
  mode: 'structured' | 'terminal',
  agent: string | undefined
): boolean =>
  mode === 'structured' &&
  !ACP_LAUNCH_SPECS.some((spec) => spec.agent === agent && spec.sharedToolProcess)

export const cannotKeepGitHubApart = (agent: string | undefined): OrchestrationError =>
  new OrchestrationError(
    'worker_agent_unavailable',
    `${agent ?? 'This agent'} can't keep this bot's work apart from the computer's own GitHub sign-in. Start the worker with another agent, such as claude or codex.`
  )

// Such workers' chats whose agent last started without GitHub. Not known after a restart.
const startedWithout = new Set<string>()

export const chatStartedWithoutGitHub = (sessionId: string): boolean =>
  startedWithout.has(sessionId)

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
  startedWithout[isPersons ? 'delete' : 'add'](sessionId)
  return !isPersons
}
