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
  keys: string[]
  reservedBytes: number
  expectedItems?: readonly ExpectedHistoryItem[]
  expectedCursor?: AgentJournalCursor
  /** The chat's own context was compacted in the history read, whether or not a row says so. */
  compacted?: true
}

export type HistoryCatchUpBatchEntry = {
  mutation: JournalLifecycleIdentityMutationInput
  expected?: Omit<ExpectedHistoryItem, 'key'>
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
  const measure = (serialized: string, expected?: ExpectedHistoryItem) => {
    const expectedText = expected ? JSON.stringify(expected) : ''
    const cost =
      Buffer.byteLength(serialized, 'utf8') +
      1 +
      (expected ? Buffer.byteLength(expectedText, 'utf8') + 1 : 0)
    return { expectedText, cost }
  }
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
  // A saved row was told of when it was written; a helper's compaction is not the chat's.
  const note = (mutation: JournalLifecycleIdentityMutationInput, expected?: object) => {
    compacted ||=
      !expected &&
      mutation.kind === 'item' &&
      !mutation.linkage &&
      isAgentSessionCompactionRow(mutation.body)
  }
  const stage = (
    mutation: JournalLifecycleIdentityMutationInput,
    expected?: ExpectedHistoryItem
  ) => {
    const serialized = JSON.stringify(mutation)
    if (expected && revised) {
      const guard = JSON.stringify(expected)
      const at = revised.get(guard)
      if (at !== undefined) {
        admit(serialized)
        serializedMutations[at] = serialized
        return
      }
      revised.set(guard, keys.length)
    }
    admit(serialized, expected)
    note(mutation, expected)
    serializedMutations.push(serialized)
    keys.push(agentJournalItemKey(mutation.identity))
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
    pushGroup(entries: readonly HistoryCatchUpBatchEntry[]) {
      const prepared = entries.map((entry) => {
        const key = agentJournalItemKey(entry.mutation.identity)
        const serialized = JSON.stringify(entry.mutation)
        const expected = entry.expected ? { ...entry.expected, key } : undefined
        return {
          key,
          serialized,
          expected,
          ...measure(serialized, expected)
        }
      })
      const addedBytes = prepared.reduce((total, entry) => total + entry.cost, 0)
      if (!fits(prepared.length, addedBytes)) {
        throw new Error('too-large')
      }
      for (const { mutation, expected } of entries) {
        note(mutation, expected)
      }
      for (const entry of prepared) {
        record(entry.serialized, entry.expectedText, entry.cost, entry.expected)
        serializedMutations.push(entry.serialized)
        keys.push(entry.key)
      }
    },
    expectItem(key: string, expected: Omit<ExpectedHistoryItem, 'key'>) {
      const item = { ...expected, key }
      admit(JSON.stringify(item))
      expectedItems.push(item)
    },
    /** Digest imported identity so retries share one settlement ID. */
    finish(settlementPrefix: string, digestOf: readonly unknown[]): HistoryCatchUpPlan {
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
      const settlementId = `${settlementPrefix}:${hash.digest('hex')}`
      // Include batch-envelope cost and the transition’s publication byte.
      const reservedBytes =
        journalHistoryResolutionBytes(settlementId, serializedMutations, expectedItems) + 512
      if (reservedBytes + 1 > HISTORY_CATCH_UP_MAX_BYTES) {
        throw new Error('too-large')
      }
      return {
        settlementId,
        serializedMutations,
        keys: [...keys],
        reservedBytes,
        ...(compacted ? { compacted } : {}),
        ...(expectedItems.length ? { expectedItems: [...expectedItems] } : {})
      }
    }
  }
}
