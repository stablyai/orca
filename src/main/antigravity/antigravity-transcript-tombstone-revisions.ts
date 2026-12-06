import type { StructuredAgentSessionHistoryJournal } from '../native-chat/agent-session-wire/journal-ingress/structured-agent-session-journal-views'

/** Leaves room under the 4,096-key observation cap for the turn rows a whole read also discovers. */
const READ_KEYS = 1_024

/**
 * Sets each target's revision to its whole item's: a preview's misses text-tail appends. Run inside
 * the cursor-bracketed observation whose preview scan chose the targets.
 */
export async function readTombstoneRevisions(
  history: StructuredAgentSessionHistoryJournal,
  targets: readonly { itemId: string; revision: number }[],
  signal: AbortSignal
): Promise<void> {
  for (let start = 0; start < targets.length; start += READ_KEYS) {
    const chunk = targets.slice(start, start + READ_KEYS)
    const entries = await history.reads
      .historyItems(
        chunk.map((target) => target.itemId),
        { signal }
      )
      .catch((error: unknown) => {
        throw error instanceof Error && error.message === 'history-workspace-too-large'
          ? new Error('too-large')
          : error
      })
    signal.throwIfAborted()
    const byKey = new Map(entries.map((entry) => [entry.key, entry]))
    for (const target of chunk) {
      const entry = byKey.get(target.itemId)
      // The preview saw this row at the same cursor, so a gone or renamed one means a write raced.
      if (!entry?.item || entry.removed || entry.canonicalItemId !== target.itemId) {
        throw new Error('stale-history')
      }
      target.revision = entry.item.revision
    }
  }
}
