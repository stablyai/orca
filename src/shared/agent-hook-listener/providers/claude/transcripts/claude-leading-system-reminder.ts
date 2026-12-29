import type { NativeChatBlock } from '../../../../native-chat/native-chat-types'

const OPEN = '<system-reminder>'
const CLOSE = '</system-reminder>'
// Journal imports clip long blocks, which can cut off a reminder's closing tag.
const CLIPPED = /\n\[Orca: output truncated \u2014 \d+ bytes total, digest [0-9a-f]+\]$/

export function withoutClaudeLeadingSystemReminders(text: string): string {
  let rest = text.trimStart()
  if (!rest.startsWith(OPEN)) {
    return text
  }
  while (rest.startsWith(OPEN)) {
    const end = rest.indexOf(CLOSE, OPEN.length)
    if (end === -1) {
      return CLIPPED.test(rest) ? '' : rest
    }
    rest = rest.slice(end + CLOSE.length).trimStart()
  }
  return rest
}

/** Hosts such as Claude Desktop save reminders ahead of the typed prompt; a reminder-only turn is kept whole so it still reads as noise. */
export function dropClaudeLeadingSystemReminders(blocks: NativeChatBlock[]): NativeChatBlock[] {
  for (const [index, block] of blocks.entries()) {
    if (block.type !== 'text') {
      return index === 0 ? blocks : blocks.slice(index)
    }
    const text = withoutClaudeLeadingSystemReminders(block.text)
    if (text === block.text && index === 0) {
      return blocks
    }
    if (text.trim()) {
      return [text === block.text ? block : { ...block, text }, ...blocks.slice(index + 1)]
    }
  }
  return blocks
}
