import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { nativeChatBotCardOf } from '../../../../../../src/shared/native-chat/bot-cards/native-chat-bot-card-kind'

const NONE: ReadonlySet<number> = new Set()

/** The Google setup a row is a card of. */
function setupRunOf(row: NativeChatMessage): string | undefined {
  if (row.role !== 'system') {
    return undefined
  }
  for (const block of row.blocks) {
    const card = block.type === 'text' ? nativeChatBotCardOf(block) : null
    if (card?.kind === 'googleSetup') {
      return `${card.value.botId}:${card.value.runId}`
    }
  }
  return undefined
}

/** The host writes a row for every step of a setup, and the chat shows one card: each setup's newest
 *  row draws it, and the rows before that draw nothing. */
export function mobileNativeChatEarlierSetupRows(
  rows: readonly NativeChatMessage[]
): ReadonlySet<number> {
  const newest = new Map<string, number>()
  let earlier: Set<number> | null = null
  rows.forEach((row, index) => {
    const run = setupRunOf(row)
    if (run === undefined) {
      return
    }
    const before = newest.get(run)
    if (before !== undefined) {
      earlier ??= new Set()
      earlier.add(before)
    }
    newest.set(run, index)
  })
  return earlier ?? NONE
}
