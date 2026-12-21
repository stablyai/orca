import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import type { AgentJournalCursor } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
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

export type PiHistoryJournalView = {
  epoch: string
  sequence: number
  physicalCursor?: AgentJournalCursor
  hasRows: boolean
  /** Imported ids in journal order, across every file in the conversation lineage. */
  accounted: ReadonlySet<string>
  /** Newest chat turn or accepted prompt, including prompts whose turn row never landed. */
  ownWorkSequence: number
}

export async function readPiHistoryJournalView(
  journal: StructuredAgentSessionHistoryJournal,
  lineage: ReadonlySet<string>,
  signal?: AbortSignal
): Promise<PiHistoryJournalView & HistoryCatchUpJournalView> {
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

/** Usable only in the journal it describes, and never past what that journal holds. */
function usablePiHistoryClaim(
  claim: PiHistoryClaim | null,
  view: PiHistoryJournalView
): PiHistoryClaim | null {
  return claim && claim.epoch === view.epoch && claim.sequence <= view.sequence ? claim : null
}

/** Adoption imports Pi identities before the first RPC open can save a cursor. */
export function piHistoryAnchor(
  claim: PiHistoryClaim | null,
  view: PiHistoryJournalView
): string | null {
  if (claim || view.ownWorkSequence > 0) {
    const usable = usablePiHistoryClaim(claim, view)
    return usable && view.ownWorkSequence <= usable.sequence ? usable.entry : null
  }
  let last: string | null = null
  for (const id of view.accounted) {
    if (!id.startsWith('continued-outside:')) {
      last = id
    }
  }
  return last && !last.startsWith('#') ? last : null
}

export function samePiHistoryJournalView(
  a: PiHistoryJournalView,
  b: PiHistoryJournalView
): boolean {
  return (
    a.epoch === b.epoch &&
    a.physicalCursor?.epoch === b.physicalCursor?.epoch &&
    a.physicalCursor?.sequence === b.physicalCursor?.sequence &&
    a.hasRows === b.hasRows &&
    a.ownWorkSequence === b.ownWorkSequence &&
    a.accounted.size === b.accounted.size &&
    [...a.accounted].every((id) => b.accounted.has(id))
  )
}
