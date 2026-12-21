// Host-side index of displaced provider conversations keyed by normalized history row ID and owner.

import {
  agentPinsAccountHome,
  isAgentSessionAccountHome,
  type AgentSessionAccountHome
} from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentSessionStoredAgent } from '../../../../shared/agent-session/lifecycle/records/agent-session-stored-agent'
import type {
  JournalWriterEffectResult,
  JournalWriterStoreResult
} from '../../../native-chat/agent-session-journal/journal-writer-effects'
import type { DeletedChat } from '../../../native-chat/chat-deletion/deleted-chats'
import { structuredAgentRuntimeMetadata } from '../installation/structured-agent-runtime-metadata'
import {
  intactHandoffOwnedRows,
  ownedConversationKey,
  type StoredOwnedConversationRow
} from './agent-session-owned-conversation-rows'
import type { AgentSessionStoreState } from './agent-session-store-state'

export type IndexedOwnedConversation = StoredOwnedConversationRow & {
  /** Row ID as Session History names it; Pi's differs from the raw native ID. */
  readonly providerSessionId: string
  /** Cached on first use; a replaced row gets a new entry. */
  parsedAccountHome?: AgentSessionAccountHome | null
}

function parseJson(json: string | null): unknown {
  try {
    return json === null ? null : JSON.parse(json)
  } catch {
    return null
  }
}

/** Decode and validate the captured account home lazily on first use. */
export function decodeOwnedConversationAccountHome(
  entry: IndexedOwnedConversation,
  definition: AgentSessionStoredAgent
): AgentSessionAccountHome | null {
  if (entry.parsedAccountHome === undefined) {
    const parsed = parseJson(entry.accountHomeJson)
    entry.parsedAccountHome =
      isAgentSessionAccountHome(parsed) && agentPinsAccountHome(definition, parsed) ? parsed : null
  }
  return entry.parsedAccountHome
}

const isStoreResult = (result: JournalWriterEffectResult): result is JournalWriterStoreResult =>
  typeof result === 'object' && result !== null && 'kind' in result && result.kind === 'store'

export class AgentSessionOwnedConversationsIndex {
  private readonly byRawKey = new Map<string, IndexedOwnedConversation>()
  // Row-ID buckets are tiny arrays; owner buckets are sets so a large owner removes in O(1).
  private readonly byLowerRowKey = new Map<string, IndexedOwnedConversation[]>()
  private readonly byOwner = new Map<string, Set<IndexedOwnedConversation>>()

  constructor(
    rows: readonly StoredOwnedConversationRow[],
    state: Pick<AgentSessionStoreState, 'records' | 'unreadableRecords'>,
    deletedChats: readonly DeletedChat[] = []
  ) {
    rows.forEach(this.addRow)
    // Upgraded handoffs: never overwrite an active match, a readable or unreadable owner, or a tombstone.
    let active: Set<string> | null = null
    for (const record of state.records.values()) {
      for (const row of intactHandoffOwnedRows(record)) {
        const key = ownedConversationKey(row.provider, row.nativeId)
        active ??= new Set(
          [...state.records.values()].flatMap((other) =>
            other.providerHandleChain.map(({ handle }) =>
              ownedConversationKey(other.provider, handle.nativeId)
            )
          )
        )
        const owner = this.byRawKey.get(key)?.sessionId
        const replaceable =
          owner === undefined ||
          (!state.records.has(owner) &&
            !state.unreadableRecords.has(owner) &&
            !deletedChats.some((chat) => chat.sessionIds.includes(owner)))
        if (replaceable && !active.has(key)) {
          this.addRow(row)
        }
      }
    }
  }

  readonly applyResults = (results: readonly JournalWriterEffectResult[]): void => {
    for (const result of results) {
      const delta = isStoreResult(result) ? result.ownedConversations : undefined
      delta?.upsert.forEach(this.addRow)
      delta?.upsertOverAbsent.forEach(this.addRow)
      for (const sessionId of delta?.removeBySessionIds ?? []) {
        this.byOwner.get(sessionId)?.forEach(this.removeEntry)
      }
    }
  }

  findExact(provider: string, providerSessionId: string): IndexedOwnedConversation[] {
    return this.findIgnoreCase(provider, providerSessionId).filter(
      (entry) => entry.providerSessionId === providerSessionId
    )
  }

  findIgnoreCase(provider: string, target: string): readonly IndexedOwnedConversation[] {
    return this.byLowerRowKey.get(ownedConversationKey(provider, target.toLowerCase())) ?? []
  }

  forOwner(sessionId: string): IndexedOwnedConversation[] {
    return [...(this.byOwner.get(sessionId) ?? [])]
  }

  private readonly addRow = (row: StoredOwnedConversationRow): void => {
    const rawKey = ownedConversationKey(row.provider, row.nativeId)
    const previous = this.byRawKey.get(rawKey)
    if (previous) {
      this.removeEntry(previous)
    }
    const history = structuredAgentRuntimeMetadata(row.provider)?.sessionHistory
    const entry: IndexedOwnedConversation = {
      ...row,
      providerSessionId: history
        ? history.rowSessionId({ handle: { nativeId: row.nativeId } })
        : row.nativeId
    }
    this.byRawKey.set(rawKey, entry)
    const rowKey = ownedConversationKey(row.provider, entry.providerSessionId.toLowerCase())
    this.byLowerRowKey.set(rowKey, [...(this.byLowerRowKey.get(rowKey) ?? []), entry])
    const owned = this.byOwner.get(row.sessionId) ?? new Set()
    this.byOwner.set(row.sessionId, owned.add(entry))
  }

  private readonly removeEntry = (entry: IndexedOwnedConversation): void => {
    this.byRawKey.delete(ownedConversationKey(entry.provider, entry.nativeId))
    const rowKey = ownedConversationKey(entry.provider, entry.providerSessionId.toLowerCase())
    const rows = this.byLowerRowKey.get(rowKey)?.filter((other) => other !== entry) ?? []
    if (rows.length > 0) {
      this.byLowerRowKey.set(rowKey, rows)
    } else {
      this.byLowerRowKey.delete(rowKey)
    }
    const owned = this.byOwner.get(entry.sessionId)
    if (owned?.delete(entry) && owned.size === 0) {
      this.byOwner.delete(entry.sessionId)
    }
  }
}
