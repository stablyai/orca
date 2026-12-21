// Host-side index of displaced provider conversations keyed by normalized history row ID and owner.

import {
  agentPinsAccountHome,
  isAgentSessionAccountHome,
  type AgentSessionAccountHome
} from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { decodePersistedAgentSessionProviderHandleChain } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type { AgentSessionStoredAgent } from '../../../../shared/agent-session/lifecycle/records/agent-session-stored-agent'
import { structuredAgentRuntimeMetadata } from '../installation/structured-agent-runtime-metadata'
import type {
  OwnedConversationsDelta,
  StoredOwnedConversationRow
} from './agent-session-owned-conversations-table'
import { isProviderHandoffBoundaryIntact } from './agent-session-record-provider-switch'

export type IndexedOwnedConversation = {
  readonly provider: string
  readonly nativeId: string
  readonly providerSessionId: string
  readonly sessionId: string
  readonly accountHomeJson: string | null
  /** Cached on first use; invalidated whenever the entry is replaced. */
  parsedAccountHome?: AgentSessionAccountHome | null
}

const pairKey = (provider: string, id: string): string => `${provider}\0${id}`

function normalizeProviderSessionId(provider: string, nativeId: string): string {
  const history = structuredAgentRuntimeMetadata(provider)?.sessionHistory
  return history ? history.rowSessionId({ handle: { nativeId } }) : nativeId
}

/** Decode and validate the captured account home lazily on first use. */
export function decodeOwnedConversationAccountHome(
  entry: IndexedOwnedConversation,
  definition: AgentSessionStoredAgent
): AgentSessionAccountHome | null {
  if (entry.parsedAccountHome !== undefined) {
    return entry.parsedAccountHome
  }
  if (entry.accountHomeJson === null) {
    return (entry.parsedAccountHome = null)
  }
  try {
    const parsed: unknown = JSON.parse(entry.accountHomeJson)
    return (entry.parsedAccountHome =
      isAgentSessionAccountHome(parsed) && agentPinsAccountHome(definition, parsed) ? parsed : null)
  } catch {
    return (entry.parsedAccountHome = null)
  }
}

export class AgentSessionOwnedConversationsIndex {
  private readonly byRawKey = new Map<string, IndexedOwnedConversation>()
  private readonly byLowerRowKey = new Map<
    string,
    IndexedOwnedConversation | IndexedOwnedConversation[]
  >()
  private readonly byOwner = new Map<string, Set<IndexedOwnedConversation>>()

  constructor(
    rows: readonly StoredOwnedConversationRow[],
    records: ReadonlyMap<string, AgentSessionRecord>
  ) {
    for (const row of rows) {
      this.addRow(row)
    }
    // On upgrade, derive still-valid previousHandleChain entries without overwriting stored or active matches.
    let activeOwners: Map<string, string> | null = null
    for (const record of records.values()) {
      const handoff = record.providerHandoff
      if (!handoff?.previousHandleChain || !isProviderHandoffBoundaryIntact(record)) {
        continue
      }
      const handoffChain = decodePersistedAgentSessionProviderHandleChain(
        handoff.previousHandleChain
      )
      if (!handoffChain?.length) {
        continue
      }
      if (!activeOwners) {
        activeOwners = new Map()
        for (const other of records.values()) {
          for (const { handle } of other.providerHandleChain) {
            activeOwners.set(pairKey(other.provider, handle.nativeId), other.sessionId)
          }
        }
      }
      const accountHomeJson = handoff.previousAccountHome
        ? JSON.stringify(handoff.previousAccountHome)
        : null
      for (const { handle } of handoffChain) {
        const rawKey = pairKey(handle.agent, handle.nativeId)
        const activeOwner = activeOwners.get(rawKey)
        if (
          !this.byRawKey.has(rawKey) &&
          (activeOwner === undefined || activeOwner === record.sessionId)
        ) {
          this.addRow({
            provider: handle.agent,
            nativeId: handle.nativeId,
            sessionId: record.sessionId,
            accountHomeJson
          })
        }
      }
    }
  }

  applyResults(results: readonly { ownedConversations?: OwnedConversationsDelta }[]): void {
    for (const result of results) {
      if (result.ownedConversations) {
        this.applyDelta(result.ownedConversations)
      }
    }
  }

  applyDelta(delta: OwnedConversationsDelta): void {
    for (const row of delta.upsert) {
      this.addRow(row)
    }
    for (const row of delta.upsertIfAbsent) {
      if (!this.byRawKey.has(pairKey(row.provider, row.nativeId))) {
        this.addRow(row)
      }
    }
    for (const sessionId of delta.removeBySessionIds) {
      const bucket = this.byOwner.get(sessionId)
      if (!bucket) {
        continue
      }
      for (const entry of bucket) {
        this.removeEntry(entry)
      }
    }
  }

  findExact(provider: string, providerSessionId: string): IndexedOwnedConversation[] {
    const slot = this.byLowerRowKey.get(pairKey(provider, providerSessionId.toLowerCase()))
    if (!slot) {
      return []
    }
    return Array.isArray(slot)
      ? slot.filter((entry) => entry.providerSessionId === providerSessionId)
      : slot.providerSessionId === providerSessionId
        ? [slot]
        : []
  }

  findIgnoreCase(provider: string, target: string): readonly IndexedOwnedConversation[] {
    const slot = this.byLowerRowKey.get(pairKey(provider, target.toLowerCase()))
    return !slot ? [] : Array.isArray(slot) ? slot : [slot]
  }

  forOwner(sessionId: string): readonly IndexedOwnedConversation[] {
    const bucket = this.byOwner.get(sessionId)
    return bucket ? [...bucket] : []
  }

  private addRow(row: StoredOwnedConversationRow): void {
    const rawKey = pairKey(row.provider, row.nativeId)
    const previous = this.byRawKey.get(rawKey)
    if (previous) {
      this.removeEntry(previous)
    }
    const entry: IndexedOwnedConversation = {
      provider: row.provider,
      nativeId: row.nativeId,
      providerSessionId: normalizeProviderSessionId(row.provider, row.nativeId),
      sessionId: row.sessionId,
      accountHomeJson: row.accountHomeJson
    }
    this.byRawKey.set(rawKey, entry)
    const lowerKey = pairKey(entry.provider, entry.providerSessionId.toLowerCase())
    const slot = this.byLowerRowKey.get(lowerKey)
    this.byLowerRowKey.set(
      lowerKey,
      !slot ? entry : Array.isArray(slot) ? (slot.push(entry), slot) : [slot, entry]
    )
    let bucket = this.byOwner.get(entry.sessionId)
    if (!bucket) {
      bucket = new Set()
      this.byOwner.set(entry.sessionId, bucket)
    }
    bucket.add(entry)
  }

  private removeEntry(entry: IndexedOwnedConversation): void {
    const rawKey = pairKey(entry.provider, entry.nativeId)
    if (this.byRawKey.get(rawKey) === entry) {
      this.byRawKey.delete(rawKey)
    }
    const lowerKey = pairKey(entry.provider, entry.providerSessionId.toLowerCase())
    const slot = this.byLowerRowKey.get(lowerKey)
    if (slot === entry) {
      this.byLowerRowKey.delete(lowerKey)
    } else if (Array.isArray(slot)) {
      const remaining = slot.filter((item) => item !== entry)
      if (remaining.length === 0) {
        this.byLowerRowKey.delete(lowerKey)
      } else {
        this.byLowerRowKey.set(lowerKey, remaining.length === 1 ? remaining[0]! : remaining)
      }
    }
    const bucket = this.byOwner.get(entry.sessionId)
    if (bucket) {
      bucket.delete(entry)
      if (bucket.size === 0) {
        this.byOwner.delete(entry.sessionId)
      }
    }
  }
}
