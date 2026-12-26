import { normalizeAgentSessionConversationName } from '../conversation-naming/agent-session-conversation-name'
import { defaultAgentChatLabel } from '../conversation-naming/agent-session-chat-label'
import { consumeContinuationContext } from '../view/messages/antigravity-orca-context-blocks'

export const CONTINUE_OPENING = 'Continue work from the prior Orca session using the context below.'
export const NEXT_MESSAGE_OPENING =
  'The saved chat history below provides context for the new user message that follows it.'
export const READ_ONLY_LINE =
  'The prior provider session is read-only context; do not resume or modify it.'
export const AGENT_LABEL = 'Original agent: '
export const TITLE_LABEL = 'Session: '

/** The name a chat handed off before it was named records: the opening line clipped to a seed. */
// Every saved-session worker bundles this file: keep Zod and the prompt builder out of it.
const OPENING_NAME_SEED = 'Continue work from the prior Orca session using…'

/** The source title recorded in a buildAgentSessionContinuationPrompt prompt; null otherwise. */
export function readAgentSessionContinuationSourceTitle(prompt: string): string | null {
  // Session scans ask this of every prompt, so a long pasted one must not be split first.
  if (!prompt.startsWith(CONTINUE_OPENING) && !prompt.startsWith(NEXT_MESSAGE_OPENING)) {
    return null
  }
  const lines = prompt.split(/\r?\n/, 5)
  if (
    (lines[0] !== CONTINUE_OPENING && lines[0] !== NEXT_MESSAGE_OPENING) ||
    lines[1] !== READ_ONLY_LINE ||
    lines[2] !== ''
  ) {
    return null
  }
  const agent = lines[3]?.startsWith(AGENT_LABEL) ? lines[3].slice(AGENT_LABEL.length) : null
  const line = agent === null ? lines[3] : lines[4]
  const title = line?.startsWith(TITLE_LABEL)
    ? normalizeAgentSessionConversationName(line.slice(TITLE_LABEL.length))
    : null
  // A source chat handed off before it was named carries the opening line's seed as its title; that
  // is no name, so a later hand-off must seed from its own prompt rather than repeat the boilerplate.
  if (title && title !== defaultAgentChatLabel(agent) && title !== OPENING_NAME_SEED) {
    return title
  }
  if (lines[0] !== NEXT_MESSAGE_OPENING) {
    return null
  }
  // The next-message block is prepended to the user's own message; that message names the session.
  const end = consumeContinuationContext(prompt, 0, prompt.length)
  return end === -1 ? null : normalizeAgentSessionConversationName(prompt.slice(end))
}
