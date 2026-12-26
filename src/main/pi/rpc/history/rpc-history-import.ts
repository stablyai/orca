import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalItemIdentity } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import { legacyItemBody } from '../../../native-chat/agent-session-journal/history-import/journal-replacement-items'
import { decodePiSessionEntryLine } from '../../../native-chat/agent-session-journal/history-import/journal-pi-active-branch'
import { journalLifecycleItemMutation } from '../../../native-chat/agent-session-journal/writing/journal-lifecycle-mutation'
import type { JournalSqlReads } from '../../../native-chat/agent-session-journal/journal-sql-reads'
import { journalKeyBatches } from '../../../native-chat/agent-session-journal/history/journal-key-batches'
import {
  continuedOutsideNotice,
  continuedOutsideRecordId,
  type HistoryCatchUpBatchEntry,
  type HistoryCatchUpPlan
} from '../../../native-chat/agent-session-wire/acquisition/structured-agent-session-history-catch-up'
import { createHistoryCatchUpBatches } from '../../../native-chat/agent-session-wire/acquisition/structured-agent-session-history-catch-up-batches'
import { asRecord } from '../../../ai-vault/parsing/session-record-fields'

export const piEntrySchema = lazyZodSchema(() =>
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

/** Read the active branch after the claim or its nearest shared ancestor; unknown claims refuse import. */
export function piBranchInTree(
  answer: PiEntriesAnswer,
  claim: string | null
): { path: PiSessionEntry[]; rewound: boolean } | 'unknown-claim' | null {
  const byId = new Map(answer.entries.map((entry) => [entry.id, entry]))
  const accounted = new Set<string>()
  for (let id = claim; id !== null && !accounted.has(id); id = byId.get(id)?.parentId ?? null) {
    if (!byId.has(id)) {
      return 'unknown-claim'
    }
    accounted.add(id)
  }
  const walked = walkFromLeaf(answer, (id) => accounted.has(id))
  if (!walked) {
    return null
  }
  return { path: walked.path, rewound: walked.stop !== claim }
}

function walkFromLeaf(
  answer: PiEntriesAnswer,
  stopsAt: (id: string) => boolean
): { path: PiSessionEntry[]; stop: string | null } | null {
  const byId = new Map(answer.entries.map((entry) => [entry.id, entry]))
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

function piTurnPending(entry: PiSessionEntry, pending: boolean): boolean {
  const message = entry.type === 'message' ? asRecord(entry.message) : null
  switch (message?.role) {
    case 'user':
    case 'toolResult':
      return true
    case 'assistant':
      return typeof message.stopReason !== 'string' || message.stopReason === 'toolUse'
    default:
      return pending
  }
}

export function completedPiHistory(path: PiSessionEntry[]): PiSessionEntry[] {
  let complete = 0
  let pending = false
  for (const [index, entry] of path.entries()) {
    pending = piTurnPending(entry, pending)
    if (!pending) {
      complete = index + 1
    }
  }
  return complete === path.length ? path : path.slice(0, complete)
}

/** Match adoption identities so both import paths deduplicate. */
export function piHistoryEntryIdentity(
  sessionFile: string,
  entryId: string,
  agent: string = 'pi'
): AgentJournalItemIdentity {
  return { provider: 'legacy', agent, sessionId: sessionFile, recordId: entryId }
}

const PI_IMPORT_TURN_BUDGET_MS = 8

/** Stage all outside rows before writing; exclude journaled entries so prior imports cannot veto newer ones. */
export async function createPiHistoryImportPlan(input: {
  sessionFile: string
  /** Imported entries dedupe against this agent's other imports. */
  agent?: string
  epoch: string
  reads: Pick<JournalSqlReads, 'savedItemIds'>
  path: readonly PiSessionEntry[]
  rewound: boolean
  divider: boolean
  check: () => void
  yieldTurn: () => Promise<void>
}): Promise<HistoryCatchUpPlan[] | null> {
  const batch = createHistoryCatchUpBatches(() => {})
  // Alias writers (provider echoes, accepted-send provider ids, context replacement, imports) map a
  // Pi key only to itself: its user rows declare `echoOf`, which writes a self-alias. Since
  // canonicalItemId(k) === k through one, a direct visible-row lookup answers as a canonical one
  // would; tombstones don't count as saved.
  const saved = new Set<string>()
  const keys = input.path.map((entry) =>
    agentJournalItemKey(piHistoryEntryIdentity(input.sessionFile, entry.id, input.agent))
  )
  for (const keyBatch of journalKeyBatches(keys)) {
    for (const key of await input.reads.savedItemIds(keyBatch)) {
      saved.add(key)
    }
    input.check()
  }
  const entryIds: string[] = []
  const turn: HistoryCatchUpBatchEntry[] = []
  let pending = false
  let turnStartedAt = performance.now()
  for (const entry of input.path) {
    // Yield on a time budget: a long import never holds main, and a busy loop adds few turns to open.
    if (performance.now() - turnStartedAt >= PI_IMPORT_TURN_BUDGET_MS) {
      await input.yieldTurn()
      turnStartedAt = performance.now()
    }
    input.check()
    // A stopped multi-commit import must never leave a prompt without its reply.
    if (!pending && turn.length > 0) {
      batch.pushGroup(turn)
      turn.length = 0
    }
    pending = piTurnPending(entry, pending)
    const identity = piHistoryEntryIdentity(input.sessionFile, entry.id, input.agent)
    if (saved.has(agentJournalItemKey(identity))) {
      continue
    }
    const message = decodePiSessionEntryLine(JSON.stringify(entry), entry.id)
    if (!message) {
      continue
    }
    const body = legacyItemBody(message)
    if (entryIds.length === 0 && input.divider) {
      turn.push({
        mutation: journalLifecycleItemMutation(
          { turnScope: AGENT_JOURNAL_THREAD_SCOPE },
          piHistoryEntryIdentity(
            input.sessionFile,
            continuedOutsideRecordId(entry.id),
            input.agent
          ),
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
    entryIds.push(entry.id)
  }
  batch.pushGroup(turn)
  return batch.size === 0
    ? null
    : batch.finish('pi-history-import', [input.epoch, input.sessionFile, entryIds])
}
