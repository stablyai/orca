import { asRecord } from '../../parsing/session-record-fields'
import { isHiddenContextOpening } from '../../parsing/session-scanner-text-normalization'

// Codex puts model context ahead of the typed request and marks the request with a heading line:
// "## My request:" (Desktop: attached files, Chrome tabs, page comments) or "## My request for
// Codex:" (IDE context; USER_MESSAGE_BEGIN in codex-rs/protocol/src/protocol.rs).
const MARKERS = ['\n## My request:\n', '\n## My request for Codex:\n']
const FIRST_NON_WHITESPACE = /\S/
const USER_SHELL_COMMAND_OPENING = '<user_shell_command>\n<command>\n'

/**
 * The trimmed request after the last request marker when context precedes it. Other text, and a
 * wrapper with an empty request (attachments only), is returned unchanged so the turn still shows.
 */
function codexUserRequestText(text: string, preserveWhitespace: boolean): string {
  const contextStart = text.search(FIRST_NON_WHITESPACE)
  // The context opens with a heading ("# Chrome tabs:") or a tag ("<page-comment-context>").
  const opening = text[contextStart]
  // Codex never extracts a request from contextual messages such as AGENTS.md or internal context.
  if ((opening !== '#' && opening !== '<') || isHiddenContextOpening(text, contextStart)) {
    return text
  }
  // Take the last marker as Codex does: context such as an IDE selection can quote an earlier one.
  let markerIndex = contextStart
  let requestStart = -1
  for (const marker of MARKERS) {
    const index = text.lastIndexOf(marker)
    if (index > markerIndex) {
      markerIndex = index
      requestStart = index + marker.length
    }
  }
  if (requestStart < 0) {
    return text
  }
  const request = text.slice(requestStart)
  return request.trim() ? (preserveWhitespace ? request : request.trim()) : text
}

/**
 * Apply codexUserRequestText to a string or to the text of each content block. Content without a
 * wrapper is returned as the same value, so callers can tell nothing was unwrapped.
 */
export function codexUserRequestContent(
  content: unknown,
  initialCwd?: string | null,
  preserveWhitespace = false
): unknown {
  if (typeof content === 'string') {
    return codexUserRequestText(content, preserveWhitespace)
  }
  if (!Array.isArray(content)) {
    return content
  }
  // Legacy Codex emits the environment as a user message before the first turn_context.
  if (initialCwd && content.length === 1) {
    const block = asRecord(content[0])
    if (
      block?.type === 'input_text' &&
      typeof block.text === 'string' &&
      block.text.startsWith(`<environment_context>\n  <cwd>${initialCwd}</cwd>\n`) &&
      block.text.endsWith('\n</environment_context>')
    ) {
      return []
    }
  }
  let unwrapped = false
  const items = content.map((item) => {
    const record = asRecord(item)
    if (typeof record?.text !== 'string') {
      return item
    }
    const text = codexUserRequestText(record.text, preserveWhitespace)
    if (text === record.text) {
      return item
    }
    unwrapped = true
    return { ...record, text }
  })
  return unwrapped ? items : content
}

/** A command run with `!`, as typed, from the user message Codex stores with its output. */
export function codexUserShellCommand(content: unknown): string | null {
  const block = Array.isArray(content) && content.length === 1 ? asRecord(content[0]) : null
  const text = typeof block?.text === 'string' ? block.text : ''
  // String searches, not a pattern: output can repeat the tags for megabytes.
  if (
    !text.startsWith(USER_SHELL_COMMAND_OPENING) ||
    !text.trimEnd().endsWith('</user_shell_command>')
  ) {
    return null
  }
  const start = USER_SHELL_COMMAND_OPENING.length
  const end = text.indexOf('\n</command>\n<result>\n', start)
  return end > start ? `!${text.slice(start, end)}` : null
}
