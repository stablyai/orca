// The receipt that a provider context holds the host's current instructions, written only once the
// agent took the turn that carried them, by the owner that sent them, into the same context.
import { isDeepStrictEqual } from 'node:util'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import {
  agentSessionProviderHandleChainHead,
  type AgentSessionProviderHandleLink
} from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { agentSessionProviderHandleRoot } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { agentSessionCompactionRoot } from '../../../../shared/agent-session/journal/agent-journal-status-item-fields'
import type { AgentSessionStoreRowWrites } from '../../../native-chat/agent-session-journal/journal-writer-store-row-changes'
import type { AgentSessionStoreState } from './agent-session-store-state'

/** Which provider context a record names: a /clear, a rewind or another provider conversation (a
 *  new handle root; a moved resume cursor is the same one) starts another. */
export function agentSessionInstructionsContext(record: AgentSessionRecord): string {
  const head = agentSessionProviderHandleChainHead(record.providerHandleChain)
  return JSON.stringify([
    head ? agentSessionProviderHandleRoot(head.handle) : null,
    record.providerContextBoundary?.operationId ?? null,
    record.rewind?.operationId ?? null,
    record.rewind?.phase ?? null
  ])
}

export function agentSessionInstructionsCompactionRoot(record: AgentSessionRecord): string | null {
  const handle = agentSessionProviderHandleChainHead(record.providerHandleChain)?.handle
  return handle &&
    handle.agent === record.provider &&
    ['claude', 'codex', 'antigravity'].includes(handle.agent)
    ? agentSessionCompactionRoot(handle.agent, handle.nativeId)
    : null
}

export function agentSessionHeldInstructionsKey(
  record: AgentSessionRecord,
  compaction: string | null
): string | null {
  const { instructionsKey, instructionsDelivery: delivery } = record
  if (delivery?.key === instructionsKey && delivery?.kind === 'launch') {
    return instructionsKey ?? null
  }
  const deliveredThrough =
    delivery?.key === instructionsKey && delivery?.kind === 'turn' ? delivery.compaction : null
  return deliveredThrough === compaction ? (instructionsKey ?? null) : null
}

export type AgentSessionInstructionsGiven = { key: string; kind: 'launch' | 'turn' }

export type AgentSessionInstructionsClaim = {
  context: string
  compaction: string | null
}

export type AgentSessionInstructionsReceipt = AgentSessionInstructionsGiven &
  AgentSessionInstructionsClaim & {
    sessionId: string
    fence: number
  }

/** Unchanged when another owner holds the session or its context changed since the turn was planned. */
export function recordAgentSessionInstructionsKey(
  record: AgentSessionRecord,
  receipt: AgentSessionInstructionsReceipt
): { record: AgentSessionRecord; result: boolean } {
  const { lease } = record
  if (
    lease.runtimeFence !== receipt.fence ||
    lease.claimStatus !== 'live' ||
    agentSessionInstructionsContext(record) !== receipt.context
  ) {
    return { record, result: false }
  }
  const { key, kind, compaction } = receipt
  if (
    record.instructionsDelivery?.key === key &&
    agentSessionHeldInstructionsKey(record, compaction) === key
  ) {
    return { record, result: true }
  }
  return {
    record: {
      ...record,
      instructionsKey: key,
      instructionsDelivery: kind === 'turn' ? { key, kind, compaction } : { key, kind }
    },
    result: true
  }
}

/** A confirmed open's receipt: an agent that rebuilds its prompt, or a new conversation, was given the
 *  launch's instructions; a resumed one keeps what the record already says. */
export function withOpenedAgentSessionInstructionsKey(
  record: AgentSessionRecord,
  launched: { key: string; rebuilt: boolean } | null | undefined,
  opened: AgentSessionProviderHandleLink
): AgentSessionRecord {
  return launched && (launched.rebuilt || opened.origin === 'created')
    ? {
        ...record,
        instructionsKey: launched.key,
        instructionsDelivery: { key: launched.key, kind: 'launch' }
      }
    : record
}

/** A context the record no longer vouches for: the next confirmed start or taken update sets it again. */
export function withoutAgentSessionInstructionsKey(record: AgentSessionRecord): AgentSessionRecord {
  const { instructionsKey: _key, instructionsDelivery: _delivery, ...rest } = record
  return rest
}

const instructionReceiptStamps = new WeakMap<AgentSessionRecord, AgentSessionRecord>()

export function agentSessionRecordStamp(
  record: AgentSessionRecord | undefined
): AgentSessionRecord | undefined {
  return record && (instructionReceiptStamps.get(record) ?? record)
}

/** A receipt-only commit leaves both notifications and the stamp they describe unchanged. */
export function withoutInstructionsOnlyWrites(
  writes: AgentSessionStoreRowWrites,
  previous: Pick<AgentSessionStoreState, 'records'>,
  next: Pick<AgentSessionStoreState, 'records'>
): AgentSessionStoreRowWrites {
  const { upsert } = writes.records
  const changed = upsert.filter(([id]) => {
    const before = previous.records.get(id)
    const after = next.records.get(id)
    const delivery = after?.instructionsDelivery
    const prior = before?.instructionsDelivery
    if (
      before &&
      after &&
      before.instructionsKey === after.instructionsKey &&
      delivery?.kind === 'turn' &&
      delivery.compaction !== null &&
      (prior?.kind !== 'turn' || prior.compaction !== delivery.compaction) &&
      isDeepStrictEqual(
        { ...before, instructionsDelivery: undefined },
        { ...after, instructionsDelivery: undefined }
      )
    ) {
      instructionReceiptStamps.set(after, instructionReceiptStamps.get(before) ?? before)
      return false
    }
    return true
  })
  return changed.length === upsert.length
    ? writes
    : { ...writes, records: { ...writes.records, upsert: changed } }
}
