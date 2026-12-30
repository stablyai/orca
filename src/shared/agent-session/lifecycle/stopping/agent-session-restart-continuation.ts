// Use one explicit prompt for both providers: Claude lacks promptless resume, and the wording requires verifying the last action before repeating it.
// Send only after opt-in through Resume or resume-automatically, with a chat attribution note. Reattach without sending remains separate.

import type { AgentSessionResumeMarker } from '../resume/agent-session-resume-marker'

export const AGENT_SESSION_RESTART_CONTINUATION_MESSAGE =
  "Orca restarted, so your previous reply was cut off partway through. Before continuing, check whether your most recent action completed — don't repeat it if it did. Then carry on."

/** For interrupted children/prompts too; name no activity because providers restate it and journal-dependent wording would change retry fingerprints. */
export const AGENT_SESSION_RESTART_WORK_CONTINUATION_MESSAGE =
  "Orca restarted. Resume the original unfinished user task with existing commitments and authorization. Check what's completed or still running before repeating actions. Recover needed interrupted work, re-ask only necessary unanswered questions, and continue until done or genuinely blocked."

/** Claude Code records an aborted permission callback as the user rejecting the tool. */
const CLAUDE_RESTART_QUESTION_GUIDANCE =
  "Your question to the user was still waiting for an answer when Orca stopped. A tool result saying the user doesn't want to proceed came from that shutdown, not from the user. Treat the question as unanswered and ask it again if you still need the answer."

/** Derive only from the marker to keep retry fingerprints stable; legacy working-lead markers retain original wording. */
export function restartContinuationMessage(
  marker: Pick<AgentSessionResumeMarker, 'activity'>
): string {
  if (marker.activity?.claudeQuestionInterrupted) {
    return `${AGENT_SESSION_RESTART_WORK_CONTINUATION_MESSAGE}\n\n${CLAUDE_RESTART_QUESTION_GUIDANCE}`
  }
  return marker.activity
    ? AGENT_SESSION_RESTART_WORK_CONTINUATION_MESSAGE
    : AGENT_SESSION_RESTART_CONTINUATION_MESSAGE
}

/** A prompt Orca wrote to continue a chat, not a person; a host may have cut it short. */
export function isRestartContinuationMessage(prompt: string): boolean {
  return [
    AGENT_SESSION_RESTART_CONTINUATION_MESSAGE,
    AGENT_SESSION_RESTART_WORK_CONTINUATION_MESSAGE
  ].some((message) => prompt.startsWith(message.slice(0, 30)))
}

/** Attribute the send in our journal, not provider params: Codex allowlists them, older servers cannot be verified, and a Codex-only field would break provider parity. */
export const AGENT_SESSION_RESTART_CONTINUATION_NOTE =
  'Orca asked this agent to continue after a restart. Your own prompt was not re-sent.'

/** Record what prevented continuation and the next step; the user's next message continues manually. */
export const AGENT_SESSION_RESTART_CONTINUATION_REFUSED_NOTE =
  "Orca couldn't continue this chat after the restart. Send a message to continue it."
export const AGENT_SESSION_RESTART_CONTINUATION_UNCONFIRMED_NOTE =
  "Orca asked this agent to continue after the restart but couldn't confirm it did. Check its latest reply before sending another message."

/** The same outcomes once a chat goes on after its agent's update: nothing restarted. */
export const AGENT_SESSION_UPDATE_CONTINUATION_NOTE = 'The agent was asked to continue.'
export const AGENT_SESSION_UPDATE_CONTINUATION_REFUSED_NOTE =
  "This chat couldn't continue. Send a message to continue it."
export const AGENT_SESSION_UPDATE_CONTINUATION_UNCONFIRMED_NOTE =
  "This agent was asked to continue after the update, but there's no confirmation that it did. Check its latest reply before sending another message."
export const AGENT_SESSION_UPDATE_NOT_CONNECTED_NOTE =
  "This chat couldn't reconnect after the update, so the agent wasn't asked to continue."

/** For unreachable chats, the restart list names the repair; advising a send would repeat the refusal. */
export const AGENT_SESSION_RESTART_NOT_CONNECTED_NOTE =
  "Orca couldn't reconnect this chat after the restart, so it didn't ask the agent to continue."

export const AGENT_SESSION_UPDATE_NOTES: ReadonlyMap<string, string> = new Map([
  [AGENT_SESSION_RESTART_CONTINUATION_NOTE, AGENT_SESSION_UPDATE_CONTINUATION_NOTE],
  [AGENT_SESSION_RESTART_CONTINUATION_REFUSED_NOTE, AGENT_SESSION_UPDATE_CONTINUATION_REFUSED_NOTE],
  [
    AGENT_SESSION_RESTART_CONTINUATION_UNCONFIRMED_NOTE,
    AGENT_SESSION_UPDATE_CONTINUATION_UNCONFIRMED_NOTE
  ],
  [AGENT_SESSION_RESTART_NOT_CONNECTED_NOTE, AGENT_SESSION_UPDATE_NOT_CONNECTED_NOTE]
])

const UPDATE_NOTE_TEXTS: ReadonlySet<string> = new Set(AGENT_SESSION_UPDATE_NOTES.values())

export function isAgentSessionUpdateNote(text: string): boolean {
  return UPDATE_NOTE_TEXTS.has(text)
}
