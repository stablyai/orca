import type { NativeChatBlock } from '../../../../shared/native-chat/native-chat-types'

// Codex's voice model hands speech to the thread wrapped in <realtime_delegation> (codex-rs
// core/src/context/realtime_delegation.rs), and Codex's contextual-fragment filter does not hide it.
// The parsing follows the Codex TUI's realtime_delegation_input.

const OPEN = '<realtime_delegation>'
const CLOSE = '</realtime_delegation>'
const INPUT_OPEN = '<input>'
const INPUT_CLOSE = '</input>'

/** The request the voice model handed to the thread, unescaped; null when the text is not one. */
export function codexRealtimeDelegationInput(text: string): string | null {
  const trimmed = text.trim()
  if (!trimmed.startsWith(OPEN) || !trimmed.endsWith(CLOSE)) {
    return null
  }
  const body = trimmed.slice(OPEN.length, trimmed.length - CLOSE.length)
  const start = body.indexOf(INPUT_OPEN)
  const end = start === -1 ? -1 : body.indexOf(INPUT_CLOSE, start + INPUT_OPEN.length)
  if (end === -1) {
    return null
  }
  return body
    .slice(start + INPUT_OPEN.length, end)
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&')
}

export function restoreVoiceRequest(
  itemType: string,
  blocks: NativeChatBlock[]
): NativeChatBlock[] {
  const only = blocks.length === 1 ? blocks[0] : undefined
  // Live hand-offs never become user rows (those come from Orca's sends); restored ones read as the
  // request the voice model handed over, not as XML.
  const handedOff =
    itemType === 'userMessage' && only?.type === 'text'
      ? codexRealtimeDelegationInput(only.text)
      : null
  return handedOff === null ? blocks : [{ type: 'text', text: handedOff }]
}
