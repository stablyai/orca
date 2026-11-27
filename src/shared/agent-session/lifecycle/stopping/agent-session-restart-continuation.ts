// Use one explicit prompt for both providers: Claude lacks promptless resume, and the wording requires verifying the last action before repeating it.
// Orca may send it more than once (it retries until one is accepted), so a repeat must cost no more than a one-line reply.
// Send only after opt-in through Resume or resume-automatically, with a chat attribution note. Reattach without sending remains separate.

import type { AgentSessionResumeMarker } from '../resume/agent-session-resume-marker'

/** Earlier builds sent the prompts without it; recognizing a prompt reads the part before it. */
const RESTART_CONTINUATION_REPEAT_CLAUSE =
  ' If you already finished or already continued after this restart, say so in one line and stop.'

const RESTART_CONTINUATION_LEAD =
  "Orca restarted, so your previous reply was cut off partway through. Before continuing, check whether your most recent action completed — don't repeat it if it did. Then carry on."

export const AGENT_SESSION_RESTART_CONTINUATION_MESSAGE =
  RESTART_CONTINUATION_LEAD + RESTART_CONTINUATION_REPEAT_CLAUSE

/** For interrupted children/prompts too; name no activity because providers restate it and journal-dependent wording would change retry fingerprints. */
const RESTART_WORK_CONTINUATION_LEAD =
  "Orca restarted. Resume the original unfinished user task with existing commitments and authorization. Check what's completed or still running before repeating actions. Recover needed interrupted work, re-ask only necessary unanswered questions, and continue until done or genuinely blocked."

export const AGENT_SESSION_RESTART_WORK_CONTINUATION_MESSAGE =
  RESTART_WORK_CONTINUATION_LEAD + RESTART_CONTINUATION_REPEAT_CLAUSE

/** Orca's own continuation prompt, this build's or an earlier one's. */
export function isAgentSessionRestartContinuationPrompt(prompt: string): boolean {
  return (
    prompt.startsWith(RESTART_CONTINUATION_LEAD) ||
    prompt.startsWith(RESTART_WORK_CONTINUATION_LEAD)
  )
}

/** Derive only from the marker to keep retry fingerprints stable; legacy working-lead markers retain original wording. */
export function restartContinuationMessage(
  marker: Pick<AgentSessionResumeMarker, 'activity'>
): string {
  return marker.activity
    ? AGENT_SESSION_RESTART_WORK_CONTINUATION_MESSAGE
    : AGENT_SESSION_RESTART_CONTINUATION_MESSAGE
}

/** Attribute the send in our journal, not provider params: Codex allowlists them, older servers cannot be verified, and a Codex-only field would break provider parity. */
export const AGENT_SESSION_RESTART_CONTINUATION_NOTE =
  'Orca asked this agent to continue after a restart. Your own prompt was not re-sent.'

/** Record what prevented continuation and the next step; the user's next message continues manually. */
export const AGENT_SESSION_RESTART_CONTINUATION_REFUSED_NOTE =
  "Orca couldn't continue this chat after the restart. Send a message to continue it."
export const AGENT_SESSION_RESTART_CONTINUATION_UNCONFIRMED_NOTE =
  "Orca asked this agent to continue after the restart but couldn't confirm it did. Check its latest reply before sending another message."

/** For unreachable chats, the restart list names the repair; advising a send would repeat the refusal. */
export const AGENT_SESSION_RESTART_NOT_CONNECTED_NOTE =
  "Orca couldn't reconnect this chat after the restart, so it didn't ask the agent to continue."
