import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import {
  captureHistoryCatchUpView,
  type HistoryCatchUpJournalView
} from '../../../native-chat/agent-session-wire/acquisition/structured-agent-session-history-catch-up'
import type { StructuredAgentSessionHistoryJournal } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-journal-views'

/** Pi entries through entry are accounted for through this journal epoch/sequence; encoded in the Pi resume cursor. */
export type PiHistoryClaim = { entry: string; epoch: string; sequence: number }

const claimSchema = lazyZodSchema(() =>
  z.object({
    entry: z.string().min(1),
    epoch: z.string().min(1),
    sequence: z.number().int().nonnegative()
  })
)

export function encodePiHistoryClaim(claim: PiHistoryClaim): string {
  return JSON.stringify(claim)
}

/** Unknown or unreadable cursors provide no history claim. */
export function decodePiHistoryClaim(value: string | undefined): PiHistoryClaim | null {
  if (value === undefined) {
    return null
  }
  try {
    const parsed = claimSchema.safeParse(JSON.parse(value))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

export type PiHistoryJournalView = HistoryCatchUpJournalView & {
  epoch: string
  sequence: number
  hasRows: boolean
  /** Imported ids in journal order, across every file in the conversation lineage. */
  accounted: ReadonlySet<string>
  lastImported?: { entry: string; sequence: number }
  /** Newest chat turn or accepted prompt, including prompts whose turn row never landed. */
  ownWorkSequence: number
}

export async function readPiHistoryJournalView(
  journal: StructuredAgentSessionHistoryJournal,
  lineage: ReadonlySet<string>,
  signal?: AbortSignal
): Promise<PiHistoryJournalView> {
  return captureHistoryCatchUpView(
    journal,
    async () => {
      const [cursor, hasRows, facts] = await Promise.all([
        journal.reads.cursor(),
        journal.reads.hasItems(),
        journal.reads.piHistory(lineage, signal)
      ])
      return { ...cursor, hasRows, ...facts }
    },
    signal
  )
}

// Adoption and idle imports write entry IDs without moving the saved RPC cursor.
export function piHistoryAnchor(
  claim: PiHistoryClaim | null,
  view: PiHistoryJournalView
): string | null {
  if (
    (claim && (claim.epoch !== view.epoch || claim.sequence > view.sequence)) ||
    view.ownWorkSequence > (claim?.sequence ?? 0)
  ) {
    return null
  }
  const imported = view.lastImported
  return imported &&
    !imported.entry.startsWith('#') &&
    (!claim || imported.sequence > claim.sequence)
    ? imported.entry
    : (claim?.entry ?? null)
}

export function canContinuePiImport(
  initial: PiHistoryJournalView,
  next: PiHistoryJournalView
): boolean {
  return initial.epoch === next.epoch && initial.ownWorkSequence === next.ownWorkSequence
}

export function samePiHistoryJournalView(
  a: PiHistoryJournalView,
  b: PiHistoryJournalView
): boolean {
  return (
    canContinuePiImport(a, b) &&
    a.physicalCursor.epoch === b.physicalCursor.epoch &&
    a.physicalCursor.sequence === b.physicalCursor.sequence &&
    a.hasRows === b.hasRows &&
    a.accounted.size === b.accounted.size &&
    [...a.accounted].every((id) => b.accounted.has(id))
  )
}
