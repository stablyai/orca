import { CONTINUE_OPENING, READ_ONLY_LINE } from './agent-session-continuation-source-title'

export const READ_IN_PARTS =
  'Read it to recover details omitted above. If you have a file-reading tool, use only that on this file, in several parts if it is long: shell commands such as grep can stop to ask me for permission. Path:'
export const CHAT_CONTEXT_HEADING =
  'Recent saved chat context (earlier messages may be omitted below):'
export const CHAT_RECORD_INSTRUCTION = {
  focused: `The complete saved chat record is at this path. ${READ_IN_PARTS}`,
  full: 'Read the complete saved chat record from this path before continuing:'
}
export const CONTINUE_CLOSING =
  'Briefly state where the previous session stopped. If work remains, continue it. If the prior task appears complete, say so and wait for my next instruction. Ask me only if the session context and workspace do not provide enough information to proceed.'

const OPENING = `${CONTINUE_OPENING}\n${READ_ONLY_LINE}\n\n`

// A quoted handoff can have the opposite instruction. Only read past the outer fence.
function readTextBlock(input: string): { text: string; rest: string } | null {
  const opening = /^(`{3,})text\n/.exec(input)
  if (!opening) {
    return null
  }
  const closing = `\n${opening[1]}\n`
  const end = input.indexOf(closing, opening[0].length)
  return end === -1
    ? null
    : { text: input.slice(opening[0].length, end), rest: input.slice(end + closing.length) }
}

/** Restored chats keep the handoff prompt, but not the dialog selection. */
export function readChatHandoffMode(raw: string): keyof typeof CHAT_RECORD_INSTRUCTION | null {
  if (!raw.startsWith(CONTINUE_OPENING) || !raw.endsWith(CONTINUE_CLOSING)) {
    return null
  }
  const prompt = raw.replaceAll('\r\n', '\n')
  if (!prompt.startsWith(OPENING)) {
    return null
  }
  // Check the first block only. A terminal capture can itself contain a complete handoff.
  const firstFence = prompt.indexOf('\n```', OPENING.length)
  if (firstFence === -1 || !prompt.endsWith(`\n\n${CHAT_CONTEXT_HEADING}`, firstFence)) {
    return null
  }
  const chat = readTextBlock(prompt.slice(firstFence + 1))
  for (const mode of ['focused', 'full'] as const) {
    const instruction = `\n${CHAT_RECORD_INSTRUCTION[mode]}\n`
    if (chat?.rest.startsWith(instruction)) {
      return readTextBlock(chat.rest.slice(instruction.length))?.text.trim() ? mode : null
    }
  }
  return null
}
