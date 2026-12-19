import type { AgentChildWorkKind } from '../../../agent-status/child-work/agent-status-child-work'
import type { AgentStatusState } from '../../../agent-status/contracts/agent-status-types'

/** A prompt the session was waiting on the user for when the stop cut it off. */
export type AgentSessionRestartPrompt = { kind: 'approval' | 'question'; label: string }

/** A child the stop cut off: a subagent, background command, monitor or workflow. */
export type AgentSessionRestartTask = { kind: AgentChildWorkKind; label: string }

/** Bounded because the activity is persisted in the recovery capsule and sent on the wire. */
export const AGENT_SESSION_RESTART_ACTIVITY_MAX_PROMPTS = 4
export const AGENT_SESSION_RESTART_ACTIVITY_MAX_TASKS = 16
export const AGENT_SESSION_RESTART_ACTIVITY_MAX_LABEL_LENGTH = 200

/** Capture display activity with the stop-time offer, never re-read rewritten history after reattach. state is the lead's own status; surviving children live in tasks (done lead plus running tasks). Omit IDs to prevent re-derivation. */
export type AgentSessionRestartActivity = {
  state: AgentStatusState
  prompts: AgentSessionRestartPrompt[]
  tasks: AgentSessionRestartTask[]
  /** A Claude question was pending at the cut, so its recorded rejection was not the user's. Older
   *  offers lack it and keep their continuation text and send fingerprints. */
  claudeQuestionInterrupted?: true
}

/** Its saved approval or question died with the agent; resuming only makes the agent ask again. */
export function restartActivityWaitsOnPerson(
  activity: AgentSessionRestartActivity | undefined
): boolean {
  return activity?.state === 'blocked' && activity.prompts.length > 0
}

/** Nothing but a person's answer is owed. Cut background commands, monitors and workflows still
 *  resume; a cut subagent may be the one asking, so it waits with the prompt. A cut Claude question
 *  resumes too: its continuation tells Claude to ask it again, so the chat doesn't strand. */
export function restartActivityOnlyWaitsOnPerson(
  activity: AgentSessionRestartActivity | undefined
): boolean {
  return (
    restartActivityWaitsOnPerson(activity) &&
    (activity?.claudeQuestionInterrupted !== true ||
      activity.prompts.some((prompt) => prompt.kind === 'approval')) &&
    !activity?.tasks.some((task) => task.kind !== 'agent')
  )
}
