import { createHash } from 'node:crypto'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalCursor } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { JournalLifecycleIdentityMutationInput } from '../../agent-session-journal/writing/journal-lifecycle-mutation'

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
  mutations: JournalLifecycleIdentityMutationInput[]
  keys: string[]
  reservedBytes: number
  expectedItems?: readonly ExpectedHistoryItem[]
  expectedCursor?: AgentJournalCursor
}

export type HistoryCatchUpBatchEntry = {
  mutation: JournalLifecycleIdentityMutationInput
  expected?: Omit<ExpectedHistoryItem, 'key'>
}

/** Stage the whole bounded plan before any sink admission. */
export function createHistoryCatchUpBatch(maxOperations = HISTORY_CATCH_UP_MAX_OPERATIONS) {
  const mutations: JournalLifecycleIdentityMutationInput[] = []
  const keys: string[] = []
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
    admissions + addedAdmissions <= maxOperations &&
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
  const stage = (
    mutation: JournalLifecycleIdentityMutationInput,
    serialized: string,
    expected?: ExpectedHistoryItem
  ) => {
    admit(serialized, expected)
    mutations.push(mutation)
    keys.push(agentJournalItemKey(mutation.identity))
  }
  return {
    get size(): number {
      return mutations.length
    },
    get bytes(): number {
      return bytes
    },
    /** What this commit staged, in order; read once, at the end. */
    contentDigest: (): string => content.digest('hex'),
    push(mutation: JournalLifecycleIdentityMutationInput, serialized = JSON.stringify(mutation)) {
      stage(mutation, serialized)
    },
    revise(
      mutation: JournalLifecycleIdentityMutationInput,
      expected: Omit<ExpectedHistoryItem, 'key'>
    ) {
      stage(mutation, JSON.stringify(mutation), {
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
          mutation: entry.mutation,
          serialized,
          expected,
          ...measure(serialized, expected)
        }
      })
      const addedBytes = prepared.reduce((total, entry) => total + entry.cost, 0)
      if (!fits(prepared.length, addedBytes)) {
        throw new Error('too-large')
      }
      for (const entry of prepared) {
        record(entry.serialized, entry.expectedText, entry.cost, entry.expected)
        mutations.push(entry.mutation)
        keys.push(entry.key)
      }
    },
    expectItem(key: string, expected: Omit<ExpectedHistoryItem, 'key'>) {
      const item = { ...expected, key }
      admit(JSON.stringify(item))
      expectedItems.push(item)
    },
    /** Digest imported identity so retries share one settlement ID. */
    finish(settlementPrefix: string, digestOf: unknown): HistoryCatchUpPlan {
      const expectations = expectedItems.length ? { expectedItems: [...expectedItems] } : {}
      const hashed = expectedItems.length ? [digestOf, expectedItems, mutations] : digestOf
      const digest = createHash('sha256').update(JSON.stringify(hashed)).digest('hex')
      const settlementId = `${settlementPrefix}:${digest}`
      // Include batch-envelope cost and the transition’s publication byte.
      const reservedBytes =
        Buffer.byteLength(JSON.stringify({ settlementId, mutations, ...expectations }), 'utf8') +
        512
      if (reservedBytes + 1 > HISTORY_CATCH_UP_MAX_BYTES) {
        throw new Error('too-large')
      }
      return { settlementId, mutations, keys: [...keys], reservedBytes, ...expectations }
    }
  }
}
