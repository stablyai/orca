import { createHash } from 'node:crypto'
import type { AgentJournalItemBody } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { NativeChatBlock } from '../../../shared/native-chat/native-chat-types'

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
  return (
    body.kind !== 'turn' &&
    !(body.kind === 'message' && body.role === 'user') &&
    (body.kind !== 'message' ||
      body.blocks.some((block) => block.type !== 'text' || block.text.length > 0))
  )
}

/** Prompts compare by digest of their UTF-16 code units, so lone surrogates stay distinct. */
export function acpWordsDigest(words: string): string {
  return createHash('sha256').update(Buffer.from(words, 'utf16le')).digest('hex')
}

/** Leaves attachments out: a replay returns them as links or inlined data. */
export function acpPromptWords(blocks: readonly NativeChatBlock[]): AcpPromptWords | null {
  const words = blocks.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n')
  return words ? { digest: acpWordsDigest(words), length: words.length } : null
}
