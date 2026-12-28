import { createHash } from 'node:crypto'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { isAgentSessionCompactionRow } from '../../../../shared/agent-session/conversation-context/agent-session-compaction'
import type { AgentJournalCursor } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { JournalLifecycleIdentityMutationInput } from '../../agent-session-journal/writing/journal-lifecycle-mutation'
import { journalHistoryResolutionBytes } from '../../agent-session-journal/writing/journal-writer-step'

export const HISTORY_CATCH_UP_MAX_OPERATIONS = 1_024
export const HISTORY_CATCH_UP_MAX_BYTES = 16 * 1024 * 1024
// Reserve finish() JSON wrapper, settlementId, 512-byte reservation margin, and publication byte.
const HISTORY_CATCH_UP_BATCH_ENVELOPE_BYTES = 1_024

export type ExpectedHistoryItem = {
  key: string
  canonicalItemId: string
  /** Read precondition only; the journal assigns the written revision. */
  revision: number
}

export type HistoryCatchUpPlan = {
  settlementId: string
  /** Each staged mutation's JSON, as staging measured it; the writer receives only this. */
  serializedMutations: readonly string[]
  toolTurns?: readonly [string, string][]
  keys: string[]
  reservedBytes: number
  expectedItems?: readonly ExpectedHistoryItem[]
  expectedCursor?: AgentJournalCursor
  /** The chat's own context was compacted in the history read, whether or not a row says so. */
  compacted?: true
  followPreviousCommit?: true
  codexHelperQueue?: { lineage: string[]; children: string[] }
  onCommitted?: () => void
}

export type HistoryCatchUpBatchEntry = {
  mutation: JournalLifecycleIdentityMutationInput
  expected?: Omit<ExpectedHistoryItem, 'key'>
}

/** The journal moved under this attempt's read, so its plan is void. */
export class StaleHistoryError extends Error {
  constructor() {
    super('stale-history')
  }
}

// A saved row was told of when it was written; a helper's compaction is not the chat's.
const importsCompaction = (mutation: JournalLifecycleIdentityMutationInput, expected?: object) =>
  !expected &&
  mutation.kind === 'item' &&
  !mutation.linkage &&
  isAgentSessionCompactionRow(mutation.body)

const measure = (serialized: string, expected?: ExpectedHistoryItem) => {
  const expectedText = expected ? JSON.stringify(expected) : ''
  const extra = expected ? Buffer.byteLength(expectedText) + 1 : 0
  return { expectedText, cost: Buffer.byteLength(serialized) + 1 + extra }
}

function prepareHistoryEntry(entry: HistoryCatchUpBatchEntry) {
  const key = agentJournalItemKey(entry.mutation.identity)
  const serialized = JSON.stringify(entry.mutation)
  const expected = entry.expected ? { ...entry.expected, key } : undefined
  const { expectedText, cost } = measure(serialized, expected)
  return { key, serialized, expected, expectedText, cost }
}

type MeasuredEntry = Omit<ReturnType<typeof prepareHistoryEntry>, 'key'> & { key: string | null }
type GroupState = { entries: MeasuredEntry[]; bytes: number; compacted: boolean }

// Only the batcher can reach the serialized rows and their measured costs.
const groups = new WeakMap<HistoryCatchUpGroup, GroupState>()

function groupState(group: HistoryCatchUpGroup): GroupState {
  const state = groups.get(group)
  if (!state) {
    throw new Error('invalid history group')
  }
  return state
}

function stageEntry(group: GroupState, prepared: MeasuredEntry) {
  if (
    group.entries.length >= HISTORY_CATCH_UP_MAX_OPERATIONS ||
    group.bytes + prepared.cost + HISTORY_CATCH_UP_BATCH_ENVELOPE_BYTES > HISTORY_CATCH_UP_MAX_BYTES
  ) {
    throw new Error('too-large')
  }
  if (prepared.expected) {
    Object.freeze(prepared.expected)
  }
  group.bytes += prepared.cost
  group.entries.push(prepared)
}

/** Measure as rows are projected. A group can roll over to the next batch without encoding twice. */
export class HistoryCatchUpGroup {
  static prepare(entries: readonly HistoryCatchUpBatchEntry[] | HistoryCatchUpGroup) {
    if (entries instanceof HistoryCatchUpGroup) {
      return entries
    }
    if (entries.length > HISTORY_CATCH_UP_MAX_OPERATIONS) {
      throw new Error('too-large')
    }
    const group = new HistoryCatchUpGroup()
    for (const entry of entries) {
      group.append(entry)
    }
    return group
  }

  constructor() {
    groups.set(this, { entries: [], bytes: 0, compacted: false })
  }

  static measure(group: HistoryCatchUpGroup) {
    const { entries, bytes } = groupState(group)
    return { size: entries.length, bytes }
  }

  append(entry: HistoryCatchUpBatchEntry) {
    const group = groupState(this)
    stageEntry(group, prepareHistoryEntry(entry))
    group.compacted ||= importsCompaction(entry.mutation, entry.expected)
  }

  expectItem(key: string, guard: Omit<ExpectedHistoryItem, 'key'>) {
    const expected = { ...guard, key }
    const serialized = JSON.stringify(expected)
    stageEntry(groupState(this), { key: null, serialized, expected, ...measure(serialized) })
  }
}

/** Stage the whole bounded plan before any sink admission. */
export function createHistoryCatchUpBatch(revisions?: 'latest') {
  const revised = revisions && new Map<string, number>()
  const serializedMutations: string[] = []
  const keys: string[] = []
  let compacted = false
  const expectedItems: ExpectedHistoryItem[] = []
  let bytes = 0
  let admissions = 0
  // What this commit stages, hashed as it is admitted, so a split import names it without reserializing.
  const content = createHash('sha256')
  const fits = (addedAdmissions: number, addedBytes: number): boolean =>
    admissions + addedAdmissions <= HISTORY_CATCH_UP_MAX_OPERATIONS &&
    bytes + addedBytes + HISTORY_CATCH_UP_BATCH_ENVELOPE_BYTES <= HISTORY_CATCH_UP_MAX_BYTES
  const record = (
    serialized: string,
    expectedText: string,
    cost: number,
    expected?: ExpectedHistoryItem
  ) => {
    bytes += cost
    admissions++
    content.update(serialized).update('\n').update(expectedText).update('\n')
    if (expected) {
      expectedItems.push(expected)
    }
  }
  const admit = (serialized: string, expected?: ExpectedHistoryItem) => {
    const { expectedText, cost } = measure(serialized, expected)
    if (!fits(1, cost)) {
      throw new Error('too-large')
    }
    record(serialized, expectedText, cost, expected)
  }
  // Replacements still consume the budget. Only writes with the same guard may share a slot.
  const slot = (id: string) => {
    const at = revised?.get(id)
    if (at === undefined) {
      revised?.set(id, keys.length)
    }
    return at
  }
  const stage = (
    mutation: JournalLifecycleIdentityMutationInput,
    expected?: ExpectedHistoryItem
  ) => {
    const serialized = JSON.stringify(mutation)
    const key = expected?.key ?? agentJournalItemKey(mutation.identity)
    const at = slot(expected && revised ? JSON.stringify(expected) : key)
    if (at !== undefined) {
      admit(serialized)
      serializedMutations[at] = serialized
      return
    }
    admit(serialized, expected)
    compacted ||= importsCompaction(mutation, expected)
    serializedMutations.push(serialized)
    keys.push(key)
  }
  return {
    get size(): number {
      return keys.length
    },
    get bytes(): number {
      return bytes
    },
    /** What this commit staged, in order; read once, at the end. */
    contentDigest: (): string => content.digest('hex'),
    push(mutation: JournalLifecycleIdentityMutationInput) {
      stage(mutation)
    },
    revise(
      mutation: JournalLifecycleIdentityMutationInput,
      expected: Omit<ExpectedHistoryItem, 'key'>
    ) {
      stage(mutation, {
        ...expected,
        key: agentJournalItemKey(mutation.identity)
      })
    },
    /** Stage entries together so an interrupted multi-batch import never splits required pairs. */
    pushGroup(entries: readonly HistoryCatchUpBatchEntry[] | HistoryCatchUpGroup) {
      const group = groupState(HistoryCatchUpGroup.prepare(entries))
      if (!fits(group.entries.length, group.bytes)) {
        throw new Error('too-large')
      }
      compacted ||= group.compacted
      for (const entry of group.entries) {
        const at = entry.key === null ? undefined : slot(entry.expectedText || entry.key)
        if (at !== undefined) {
          serializedMutations[at] = entry.serialized
          record(entry.serialized, entry.expectedText, entry.cost)
          continue
        }
        record(entry.serialized, entry.expectedText, entry.cost, entry.expected)
        if (entry.key !== null) {
          serializedMutations.push(entry.serialized)
          keys.push(entry.key)
        }
      }
    },
    expectItem(key: string, expected: Omit<ExpectedHistoryItem, 'key'>) {
      const item = { ...expected, key }
      admit(JSON.stringify(item))
      expectedItems.push(item)
    },
    /** Digest imported identity so retries share one settlement ID. */
    finish(
      settlementPrefix: string,
      digestOf: readonly unknown[],
      toolTurns?: HistoryCatchUpPlan['toolTurns'],
      queue?: HistoryCatchUpPlan['codexHelperQueue']
    ): HistoryCatchUpPlan {
      // Hashes the staged text as the JSON of [digestOf, expectedItems, mutations], never joining it.
      const hash = createHash('sha256')
      if (expectedItems.length) {
        hash.update(`[${JSON.stringify(digestOf)},${JSON.stringify(expectedItems)},[`)
        for (const [index, serialized] of serializedMutations.entries()) {
          if (index > 0) {
            hash.update(',')
          }
          hash.update(serialized)
        }
        hash.update(']]')
      } else {
        hash.update(JSON.stringify(digestOf))
      }
      if (toolTurns) {
        let toolBytes = 0
        for (const binding of toolTurns) {
          const encoded = JSON.stringify(binding)
          toolBytes += Buffer.byteLength(encoded) + 1
          if (toolBytes > HISTORY_CATCH_UP_MAX_BYTES) {
            throw new Error('too-large')
          }
          hash.update(encoded)
        }
      }
      const settlementId = `${settlementPrefix}:${hash.digest('hex')}`
      // Include batch-envelope cost and the transition’s publication byte.
      const reservedBytes =
        journalHistoryResolutionBytes(settlementId, {
          serializedMutations,
          expectedItems,
          codexHelperQueue: queue,
          toolTurns
        }) + 512
      if (reservedBytes + 1 > HISTORY_CATCH_UP_MAX_BYTES) {
        throw new Error('too-large')
      }
      return {
        settlementId,
        serializedMutations,
        ...(toolTurns ? { toolTurns } : {}),
        keys: [...keys],
        ...(queue ? { codexHelperQueue: queue } : {}),
        reservedBytes,
        ...(compacted ? { compacted } : {}),
        ...(expectedItems.length ? { expectedItems: [...expectedItems] } : {})
      }
    }
  }
}
