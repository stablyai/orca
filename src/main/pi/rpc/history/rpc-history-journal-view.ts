import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import {
  agentJournalSubmissionKey,
  parseAgentJournalItemKey
} from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { isQueuedAgentJournalSubmission } from '../../../../shared/agent-session/requests/agent-session-queued-submission'
import type { AgentJournalCursor } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentSessionForkedFrom } from '../../../../shared/agent-session/lifecycle/records/agent-session-forked-from'
import { nativeCopyCoverage } from '../../../native-chat/agent-session-journal/context-epochs/journal-history-origin'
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
  /** Imported legacy entries already stored in the journal for files in this conversation lineage. */
  accounted: ReadonlySet<string>
  /** Entries explicitly covered by native_copy historyOrigin on a forked conversation. */
  copyCovered: ReadonlySet<string>
  /** Newest chat turn or accepted prompt, including prompts whose turn row never landed. */
  ownWorkSequence: number
}

export async function readPiHistoryJournalView(
  journal: StructuredAgentSessionHistoryJournal,
  lineage: ReadonlySet<string>,
  sessionFile?: string,
  inheritedBoundary?: AgentSessionForkedFrom['childBoundary']
): Promise<PiHistoryJournalView & HistoryCatchUpJournalView> {
  return captureHistoryCatchUpView(journal, async () => {
    const [cursor, hasRows, accepted, rawOrigin] = await Promise.all([
      journal.reads.cursor(),
      journal.reads.hasItems(),
      journal.reads.input({ kind: 'accepted-submissions' }),
      journal.reads.historyOrigin()
    ])
    const queued = new Set(
      accepted.submissions
        .filter(isQueuedAgentJournalSubmission)
        .map((send) => agentJournalSubmissionKey(send.clientMessageId))
    )
    const accounted = new Set<string>()
    const copyCovered = new Set<string>()
    const coverageFiles = sessionFile ? new Set([...lineage, sessionFile]) : lineage
    for (const file of coverageFiles) {
      const covered = nativeCopyCoverage(rawOrigin, 'pi', 'pi-entry', {
        kind: 'opaque',
        agent: 'pi',
        value: file
      })
      for (const id of covered ?? []) {
        copyCovered.add(id)
      }
    }
    // A prompt accepted before its turn row landed still counts from its acceptance.
    let ownWorkSequence = accepted.latestReceiptSequence
    const boundaryItemId =
      copyCovered.size > 0 && inheritedBoundary?.kind === 'item'
        ? inheritedBoundary.itemId
        : undefined
    let passedInheritedBoundary = boundaryItemId === undefined
    let ownWorkBeforeBoundary = 0
    await journal.reads.visitItems(
      {
        kinds: ['message', 'tool-call', 'diff', 'approval', 'question', 'status', 'turn'],
        // Only ids, kinds and turn facts are read here, never output text.
        outputs: 'preview'
      },
      (itemId, sequence, body) => {
        const identity = parseAgentJournalItemKey(itemId)
        if (
          identity?.provider === 'legacy' &&
          identity.agent === 'pi' &&
          lineage.has(identity.sessionId)
        ) {
          accounted.add(identity.recordId)
        } else if (
          body.kind === 'turn' ||
          (identity?.provider === 'orca' && body.kind === 'message' && !queued.has(itemId))
        ) {
          if (passedInheritedBoundary) {
            ownWorkSequence = Math.max(ownWorkSequence, sequence)
          } else {
            ownWorkBeforeBoundary = Math.max(ownWorkBeforeBoundary, sequence)
          }
        }
        if (boundaryItemId !== undefined && itemId === boundaryItemId) {
          passedInheritedBoundary = true
        }
      }
    )
    if (!passedInheritedBoundary) {
      ownWorkSequence = Math.max(ownWorkSequence, ownWorkBeforeBoundary)
    }
    return {
      epoch: cursor.epoch,
      sequence: cursor.sequence,
      hasRows,
      accounted,
      copyCovered,
      ownWorkSequence
    }
  })
}

/** Usable only in the journal it describes, and never past what that journal holds. */
export function usablePiHistoryClaim(
  claim: PiHistoryClaim | null,
  view: PiHistoryJournalView
): PiHistoryClaim | null {
  return claim && claim.epoch === view.epoch && claim.sequence <= view.sequence ? claim : null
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
    [...a.accounted].every((id) => b.accounted.has(id)) &&
    a.copyCovered.size === b.copyCovered.size &&
    [...a.copyCovered].every((id) => b.copyCovered.has(id))
  )
}
