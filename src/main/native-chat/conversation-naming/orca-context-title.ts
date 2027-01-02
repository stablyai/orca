import {
  CONTINUE_OPENING,
  INSTRUCTED_CONTINUE_OPENING,
  NEXT_MESSAGE_OPENING
} from '#shared/agent-session/conversation-context/agent-session-continuation-source-title'

/** How the text Orca puts ahead of a person's words can open. */
const ORCA_CONTEXT_OPENINGS = [
  '[Orca: ',
  '[Orca rules update: ',
  '[Orca sent this ',
  '[Your MEMORY.md changed outside this chat',
  '[Your memory/ topic files changed outside this chat',
  '[Your SOUL.md was updated;',
  '[The skills from your linked projects',
  '[You have no skills from linked projects now',
  '<orca_context>',
  '<orca-first-run>',
  CONTINUE_OPENING,
  INSTRUCTED_CONTINUE_OPENING,
  NEXT_MESSAGE_OPENING
]

const CLIPPED_ELLIPSIS = /(?:\u2026|\.{3})$/
const MIN_CLIPPED_OPENING_LENGTH = 32

/** Some agents title a chat with the start of its first prompt, which is Orca's context when any rode ahead. */
export function isOrcaContextTitle(title: string): boolean {
  const clipped = title.replace(CLIPPED_ELLIPSIS, '').trimEnd()
  return ORCA_CONTEXT_OPENINGS.some(
    (opening) =>
      title.startsWith(opening) ||
      (clipped.length >= MIN_CLIPPED_OPENING_LENGTH && opening.startsWith(clipped))
  )
}
