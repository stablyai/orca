import type { AgentJournalOrcaCardItem } from '../../../../shared/agent-journal-orca-card-items'
import type { AgentJournalCursor } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import type {
  AgentJournalPlainStatusItem,
  AgentJournalRenderItem
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type {
  JournalItemAppendInput,
  JournalItemAppendOptions,
  JournalLifecycleBatchInput
} from '../journal-store-contracts'
import type { JournalSqlFailure } from '../journal-sql-failure'
import type { JournalLifecycleIdentityMutationInput } from './journal-lifecycle-mutation'
import type { JournalTimelineItemResolution } from './journal-timeline-resolution'
import type { ProviderTimelineSettlementResolution } from '../../agent-session-timeline/provider-timeline-writer-resolution'

export type JournalHistoryCheckpoint = { source: string; offset: number; rowId: string }

export type JournalHistoryResolution = {
  checkpoint?: JournalHistoryCheckpoint
  kind: 'history-catch-up'
  expectedCursor: AgentJournalCursor
  expectedItems: readonly { key: string; canonicalItemId: string; revision: number }[]
  /** Each mutation's JSON: main posts strings, not their object graph. */
  serializedMutations: readonly string[]
  permit: Int32Array<SharedArrayBuffer>
  deadline: number
}

/** UTF-8 bytes of the write envelope, measured without joining its mutations. */
export function journalHistoryResolutionBytes(
  settlementId: string,
  serializedMutations: readonly string[],
  expectedItems: JournalHistoryResolution['expectedItems'],
  checkpoint?: JournalHistoryCheckpoint
): number {
  const envelope = JSON.stringify({
    settlementId,
    mutations: [],
    checkpoint,
    ...(expectedItems.length ? { expectedItems } : {})
  })
  let bytes = Buffer.byteLength(envelope, 'utf8') + Math.max(0, serializedMutations.length - 1)
  for (const serialized of serializedMutations) {
    bytes += Buffer.byteLength(serialized, 'utf8')
  }
  return bytes
}

export function parseJournalHistoryCheckpoint(
  json: unknown,
  sequence: number
): JournalHistoryCheckpoint | null {
  if (typeof json !== 'string') {
    return null
  }
  try {
    const point = JSON.parse(json)
    return point?.sequence === sequence &&
      typeof point.source === 'string' &&
      typeof point.rowId === 'string' &&
      Number.isSafeInteger(point.offset) &&
      point.offset > 0
      ? { source: point.source, offset: point.offset, rowId: point.rowId }
      : null
  } catch {
    return null
  }
}

export function parseJournalHistoryMutations(
  serializedMutations: readonly string[]
): JournalLifecycleIdentityMutationInput[] {
  // SAFETY: each string is JSON.stringify of a JournalLifecycleIdentityMutationInput that
  // createHistoryCatchUpBatch staged; main and the SQL worker always ship in the same bundle.
  return serializedMutations.map((serialized): JournalLifecycleIdentityMutationInput =>
    JSON.parse(serialized)
  )
}

export type JournalWriterSettlementResolution =
  | JournalHistoryResolution
  | ProviderTimelineSettlementResolution

export type JournalWriterStep =
  | ({ kind: 'item'; reservedBytes: number } & JournalItemAppendInput)
  | {
      kind: 'lifecycle'
      reservedBytes: number
      input: Pick<JournalLifecycleBatchInput, 'settlementId' | 'mutations' | 'fence' | 'ownerFence'>
    }
  | (Omit<JournalItemAppendInput, 'body'> & {
      kind: 'creation-fact'
      epoch: string
      reservedBytes: number
      /** Orca's own cards and status lines; each named once by its identity. */
      body: AgentJournalOrcaCardItem | AgentJournalPlainStatusItem
    })
  | {
      kind: 'resolved-item'
      reservedBytes: number
      options: JournalItemAppendOptions
      resolution: JournalTimelineItemResolution
    }
  | {
      kind: 'settlement'
      settlementId: string
      reservedBytes: number
      fence: number
      ownerFence?: number
      recovered?: true
      resolution: JournalWriterSettlementResolution
    }

export type JournalStepOutcome =
  | {
      kind: 'committed'
      wrote: boolean
      stopped?: true
    }
  | {
      kind: 'dropped'
      reason?: 'turn-settled' | 'item-settled' | 'request-pending'
      turnItemId?: string
      stopped?: true
    }

export type JournalStepsResult = {
  outcomes: JournalStepOutcome[]
  cursor?: AgentJournalCursor
  items?: AgentJournalRenderItem[]
  failure?: JournalSqlFailure
}
