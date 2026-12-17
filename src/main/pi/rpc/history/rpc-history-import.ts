import { z } from 'zod'
import { asRecord } from '../../../ai-vault/parsing/session-record-fields'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalItemIdentity } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import { legacyItemBody } from '../../../native-chat/agent-session-journal/history-import/journal-replacement-items'
import { decodePiSessionEntryLine } from '../../../native-chat/agent-session-journal/history-import/journal-pi-active-branch'
import '../../../native-chat/agent-session-journal/writing/journal-row-builders'
import { journalLifecycleItemMutation } from '../../../native-chat/agent-session-journal/writing/journal-lifecycle-mutation'
import type { JournalSqlReads } from '../../../native-chat/agent-session-journal/journal-sql-reads'
import { journalKeyBatches } from '../../../native-chat/agent-session-journal/journal-key-batches'
import {
  continuedOutsideNotice,
  continuedOutsideRecordId,
  type HistoryCatchUpBatchEntry,
  type HistoryCatchUpPlan
} from '../../../native-chat/agent-session-wire/acquisition/structured-agent-session-history-catch-up'
import { createHistoryCatchUpBatches } from '../../../native-chat/agent-session-wire/acquisition/structured-agent-session-history-catch-up-batches'

const piEntrySchema = lazyZodSchema(() =>
  z.looseObject({
    id: z.string().min(1),
    parentId: z.string().min(1).nullable(),
    type: z.string()
  })
)
export type PiSessionEntry = z.infer<typeof piEntrySchema>

/** get_entries returns append order, including abandoned branches. */
export const piEntriesAnswerSchema = lazyZodSchema(() =>
  z.object({
    entries: z.array(piEntrySchema),
    leafId: z.string().min(1).nullable()
  })
)
export type PiEntriesAnswer = z.infer<typeof piEntriesAnswerSchema>

/** Walk from the leaf to the claim; null requires a whole-tree read to place an earlier rewind. */
export function piBranchSince(
  answer: PiEntriesAnswer,
  claim: string
): { path: PiSessionEntry[]; rewound: false } | null {
  const walked = walkFromLeaf(answer, (id) => id === claim)
  return walked?.stop === claim ? { path: walked.path, rewound: false } : null
}

function ancestry(
  byId: ReadonlyMap<string, PiSessionEntry>,
  tip: string | null
): Set<string> | null {
  const ids = new Set<string>()
  let id = tip
  while (id !== null) {
    const entry = byId.get(id)
    if (!entry || ids.has(id)) {
      return null
    }
    ids.add(id)
    id = entry.parentId
  }
  return ids
}

/** The latest visible branch determines rewind status. Native rows on the claimed branch
 * have no legacy Pi identities, so exclude that lineage even after an external rewind. */
export function piBranchInTree(
  answer: PiEntriesAnswer,
  anchor: string | null,
  claimed: string | null = null
): { path: PiSessionEntry[]; rewound: boolean } | 'unknown-claim' | null {
  const byId = new Map(answer.entries.map((entry) => [entry.id, entry]))
  const visible = ancestry(byId, anchor)
  const native = claimed === anchor ? visible : ancestry(byId, claimed)
  if (!visible || !native) {
    return 'unknown-claim'
  }
  const walked = walkFromLeaf(answer, (id) => visible.has(id), byId)
  if (!walked) {
    return null
  }
  return {
    path: walked.path.filter((entry) => !native.has(entry.id)),
    rewound: walked.stop !== anchor
  }
}

function walkFromLeaf(
  answer: PiEntriesAnswer,
  stopsAt: (id: string) => boolean,
  byId = new Map(answer.entries.map((entry) => [entry.id, entry]))
): { path: PiSessionEntry[]; stop: string | null } | null {
  const path: PiSessionEntry[] = []
  let current = answer.leafId
  while (current !== null && !stopsAt(current)) {
    const entry = byId.get(current)
    if (!entry) {
      return null
    }
    // Deleting visited IDs bounds cycles as incomplete history.
    byId.delete(current)
    path.push(entry)
    current = entry.parentId
  }
  return { path: path.toReversed(), stop: current }
}

/** Match adoption identities so both import paths deduplicate. */
export function piHistoryEntryIdentity(
  sessionFile: string,
  entryId: string
): AgentJournalItemIdentity {
  return { provider: 'legacy', agent: 'pi', sessionId: sessionFile, recordId: entryId }
}

/** Standalone summaries can settle independently. Inside a turn they cannot finish it. */
function completeAfterEntry(complete: boolean, entry: PiSessionEntry): boolean {
  const message = asRecord(entry.message)
  if (message?.role === 'assistant') {
    return (
      message.stopReason === 'stop' ||
      message.stopReason === 'length' ||
      message.stopReason === 'error' ||
      message.stopReason === 'aborted'
    )
  }
  return message?.role === 'user' || message?.role === 'toolResult' ? false : complete
}

export function completePiTail(path: readonly PiSessionEntry[]) {
  return path.reduce(completeAfterEntry, true)
}

const PI_IMPORT_TURN_BUDGET_MS = 8

/** Stage all outside rows before writing; exclude journaled entries so prior imports cannot veto newer ones. */
export async function createPiHistoryImportPlan(input: {
  sessionFile: string
  epoch: string
  reads: Pick<JournalSqlReads, 'savedItemIds'>
  path: readonly PiSessionEntry[]
  rewound: boolean
  divider: boolean
  check: () => void
  yieldTurn: () => Promise<void>
}): Promise<HistoryCatchUpPlan[] | null> {
  const batches = createHistoryCatchUpBatches(() => {})
  const turn: HistoryCatchUpBatchEntry[] = []
  // Alias writers (provider echoes, accepted-send provider ids, context replacement, imports) map a
  // Pi key only to itself: its user rows declare `echoOf`, which writes a self-alias. Since
  // canonicalItemId(k) === k through one, a direct visible-row lookup answers as a canonical one
  // would; tombstones don't count as saved.
  const saved = new Set<string>()
  const keys = input.path.map((entry) =>
    agentJournalItemKey(piHistoryEntryIdentity(input.sessionFile, entry.id))
  )
  for (const keyBatch of journalKeyBatches(keys)) {
    for (const key of await input.reads.savedItemIds(keyBatch)) {
      saved.add(key)
    }
    input.check()
  }
  let complete = true
  let turnStartedAt = performance.now()
  for (const entry of input.path) {
    // Yield on a time budget: a long import never holds main, and a busy loop adds few turns to open.
    if (performance.now() - turnStartedAt >= PI_IMPORT_TURN_BUDGET_MS) {
      await input.yieldTurn()
      turnStartedAt = performance.now()
    }
    input.check()
    // Track boundaries even when the terminal entry has no displayable content.
    if (complete && turn.length) {
      batches.pushGroup(turn)
      turn.length = 0
    }
    complete = completeAfterEntry(complete, entry)
    const identity = piHistoryEntryIdentity(input.sessionFile, entry.id)
    if (saved.has(agentJournalItemKey(identity))) {
      continue
    }
    const message = decodePiSessionEntryLine(JSON.stringify(entry), entry.id)
    if (!message) {
      continue
    }
    const body = legacyItemBody(message)
    if (!batches.size && !turn.length && input.divider) {
      turn.push({
        mutation: journalLifecycleItemMutation(
          { turnScope: AGENT_JOURNAL_THREAD_SCOPE },
          piHistoryEntryIdentity(input.sessionFile, continuedOutsideRecordId(entry.id)),
          continuedOutsideNotice(input.rewound)
        )
      })
    }
    // History imports must never become sends eligible for delivery recovery.
    turn.push({
      mutation: journalLifecycleItemMutation(
        {
          turnScope: AGENT_JOURNAL_THREAD_SCOPE,
          ...(body.kind === 'message' && body.role === 'user' ? { echoOf: null } : {})
        },
        identity,
        body
      )
    })
  }
  batches.pushGroup(turn)
  return batches.size === 0
    ? null
    : batches.finish('pi-history-import', [input.epoch, input.sessionFile])
}
