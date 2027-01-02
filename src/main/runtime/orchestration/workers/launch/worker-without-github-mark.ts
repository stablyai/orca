import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { keptRunningProviderRelayPid } from '../../../../provider-relay/provider-relay-launch-inventory'
import { sharesToolProcess } from '../../../../agent-acp/acp-launch-registry'
import { isOrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
import { canonicalOrcaSessionId } from '../../addressing/session-lineage/canonical-orca-session-id'
import { SETTLED_DISPATCH_STATES } from '../../db/lifecycle-transition'
import { dispatchReadsMail } from '../../db/dispatch-mailbox-selection'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { OrchestrationError } from '../../orchestration-error'
import { startedAway } from '../../../../bots/github/started-github-account'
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
): boolean => mode === 'structured' && !(agent && sharesToolProcess(agent))

export const cannotKeepGitHubApart = (
  agent: string | undefined,
  terminal?: string
): OrchestrationError =>
  new OrchestrationError(
    'worker_agent_unavailable',
    terminal
      ? `${terminal} may have the computer's own GitHub sign-in, which this bot's work must not use. Start a new worker without --terminal.`
      : `${agent ?? 'This agent'} can't keep this bot's work apart from the computer's own GitHub sign-in. Start the worker with another agent, such as claude or codex.`
  )

/** Whatever its tab says: an agent that runs there may have the person's GitHub sign-in, which this work
 *  must not use. After a restart nobody knows, and it is refused too. */
export function refuseChatOnComputersGitHub(sessionId: string, dispatchId: string): void {
  if (
    (getStructuredAgentSessionHost()?.reads.agentRunning(sessionId) ||
      keptRunningProviderRelayPid(sessionId) !== null) &&
    !startedAway(sessionId)
  ) {
    throw new OrchestrationError(
      'worker_not_restartable',
      `The chat of Dispatch ${dispatchId}'s worker runs on, maybe with the GitHub sign-in of a person who went on in it; start a new worker with worker-start, or send again once that chat is closed. No effects were applied.`,
      { effectsApplied: false }
    )
  }
}

/** Whether the agent of a chat that starts now is such a worker's, whose task is still open; after that
 *  the chat is its person's. */
export function chatStartsWithoutGitHub(db: OrchestrationDb, sessionId: string): boolean {
  const dispatch = newestTaskOf(db, sessionId)
  return (
    dispatch !== undefined && dispatchWithoutGitHub(db, dispatch.id) && dispatchReadsMail(dispatch)
  )
}

/** Whether the chat had a task and its newest one has ended. By its final status alone: a bot that can't
 *  be found, as while bots are off, says nothing about it, and a worker asked to stop may still run. */
export function chatTaskHasEnded(db: OrchestrationDb, sessionId: string): boolean {
  const dispatch = newestTaskOf(db, sessionId)
  return dispatch !== undefined && SETTLED_DISPATCH_STATES.has(dispatch.status)
}

function newestTaskOf(db: OrchestrationDb, sessionId: string) {
  const id = isOrcaSessionId(sessionId)
    ? db.dispatchBriefs.workerChatDispatch(canonicalOrcaSessionId(sessionId))
    : null
  return id ? db.dispatches.getDispatchContextById(id) : undefined
}
