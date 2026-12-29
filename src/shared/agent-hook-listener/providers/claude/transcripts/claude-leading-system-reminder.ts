import type { NativeChatBlock } from '../../../../native-chat/native-chat-types'

const OPEN = '<system-reminder>'
const CLOSE = '</system-reminder>'
// Journal imports clip long blocks, which can cut off a reminder's closing tag.
const CLIPPED = /\n\[Orca: output truncated \u2014 \d+ bytes total, digest [0-9a-f]+\]$/

function withoutLeadingReminders(text: string): string {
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

// A spaced or inline mention of the tag can be part of the typed prompt.
function continuesClippedReminder(next = ''): boolean {
  const end = next.indexOf(CLOSE)
  if (end === -1 || (end > 0 && /\s/.test(next[end - 1])) || next.slice(0, end).includes(OPEN)) {
    return false
  }
  const tail = next.slice(end + CLOSE.length)
  return !tail.trim() || /^\r?\n/.test(tail) || tail.startsWith(OPEN)
}

// An imported reminder can span blocks or lose its end to the importer's per-block size limit.
export function claudePromptAfterReminders(parts: string[]): string {
  let continued = false
  for (const [index, block] of parts.entries()) {
    let text = block
    if (continued) {
      const end = text.indexOf(CLOSE)
      if (end === -1) {
        continue
      }
      text = text.slice(end + CLOSE.length)
    }
    const rest = withoutLeadingReminders(text).trimStart()
    continued = rest.startsWith(OPEN)
    if (rest && !continued) {
      return [rest, ...parts.slice(index + 1)].join('\n')
    }
    if (!continued && CLIPPED.test(text)) {
      continued = continuesClippedReminder(parts[index + 1])
    }
  }
  return ''
}

/** Hosts such as Claude Desktop save reminders ahead of the typed prompt; a reminder-only turn is kept whole so it still reads as noise. */
export function dropClaudeLeadingSystemReminders(blocks: NativeChatBlock[]): NativeChatBlock[] {
  for (const [index, block] of blocks.entries()) {
    if (block.type !== 'text') {
      return index === 0 ? blocks : blocks.slice(index)
    }
    const text = withoutLeadingReminders(block.text)
    if (text === block.text && index === 0) {
      return blocks
    }
    if (text.trim()) {
      return [text === block.text ? block : { ...block, text }, ...blocks.slice(index + 1)]
    }
  }
  return blocks
}
