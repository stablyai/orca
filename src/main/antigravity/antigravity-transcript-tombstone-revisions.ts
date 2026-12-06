import type { StructuredAgentSessionHistoryJournal } from '../native-chat/agent-session-wire/journal-ingress/structured-agent-session-journal-views'

/**
 * Sets each target's revision to its whole item's: a preview's misses text-tail appends. Run inside
 * the cursor-bracketed observation whose preview scan chose the targets.
 */
export async function readTombstoneRevisions(
  history: StructuredAgentSessionHistoryJournal,
  targets: readonly { itemId: string; revision: number }[],
  signal: AbortSignal
): Promise<void> {
  if (targets.length === 0) {
    return
  }
  const entries = await history.reads.itemRevisions(
    targets.map((target) => target.itemId),
    { signal }
  )
  signal.throwIfAborted()
  const byKey = new Map(entries.map((entry) => [entry.itemId, entry]))
  for (const target of targets) {
    const entry = byKey.get(target.itemId)
    // The preview saw this row at the same cursor, so a gone or renamed one means a write raced.
    if (
      entry === undefined ||
      entry.revision === null ||
      entry.removed ||
      entry.canonicalItemId !== target.itemId
    ) {
      throw new Error('stale-history')
    }
    target.revision = entry.revision
  }
}
