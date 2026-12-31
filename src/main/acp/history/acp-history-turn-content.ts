import { createHash } from 'node:crypto'
import type { AgentJournalItemBody } from '#shared/agent-session/journal/agent-session-journal-types'
import type { NativeChatBlock } from '#shared/native-chat/native-chat-types'

/** What a prompt says, as coverage matching compares it. */
export type AcpPromptWords = { digest: string; length: number }

/** A chat-sent turn as coverage matching compares it. */
export type AcpNativeTurn = {
  itemId: string
  sequence: number
  words: AcpPromptWords | null
  output: boolean
}

export function acpHistoryHasOutput(body: AgentJournalItemBody): boolean {
  if (body.kind === 'turn') {
    return false
  }
  if (body.kind !== 'message') {
    return true
  }
  if (body.role === 'user') {
    return false
  }
  const blocks = body.blocks
  for (let i = 0; i < blocks.length; i += 1) {
    const block = blocks[i]
    if (block.type !== 'text' || block.text.length > 0) {
      return true
    }
  }
  return false
}

/** Prompts compare by digest of their UTF-16 code units, so lone surrogates stay distinct. */
export function acpWordsDigest(words: string): string {
  return createHash('sha256').update(Buffer.from(words, 'utf16le')).digest('hex')
}

/** Leaves attachments out: a replay returns them as links or inlined data. */
export function acpPromptWords(blocks: readonly NativeChatBlock[]): AcpPromptWords | null {
  let firstText: string | undefined
  let parts: string[] | undefined
  for (let i = 0; i < blocks.length; i += 1) {
    const block = blocks[i]
    if (block.type === 'text') {
      if (firstText === undefined) {
        firstText = block.text
      } else if (parts === undefined) {
        parts = [firstText, block.text]
      } else {
        parts.push(block.text)
      }
    }
  }
  const words = parts !== undefined ? parts.join('\n') : (firstText ?? '')
  return words ? { digest: acpWordsDigest(words), length: words.length } : null
}
