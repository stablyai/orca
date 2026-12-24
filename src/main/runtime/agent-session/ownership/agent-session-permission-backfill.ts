import { configuredChatPermissionMode } from '../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionStoreTransactions } from '../records/agent-session-store-transactions'

/** Backfill once as the chat host installs; legacy chats used their agent's Arguments. */
export function backfillAgentSessionPermissionModes(
  store: AgentSessionStoreTransactions,
  ranWithFullAccess: (provider: string) => boolean
): Promise<void> {
  if (store.readOnly) {
    return Promise.resolve()
  }
  const fullAccess = new Map(
    [...new Set([...store.state.records.values()].map((record) => record.provider))].map(
      (provider) => [provider, ranWithFullAccess(provider)]
    )
  )
  return store.command({ kind: 'permission-backfill', fullAccess })
}

export function applyAgentSessionPermissionBackfill(
  records: Map<string, AgentSessionRecord>,
  fullAccess: ReadonlyMap<string, boolean>
): void {
  for (const [id, record] of records) {
    if (record.permissionMode !== undefined) {
      continue
    }
    const { permissionMode: saved, ...options } = record.options ?? {}
    const legacyMode = record.provider === 'mistral-vibe' && saved === 'auto' ? 'ask' : saved
    const permissionMode =
      legacyMode ??
      configuredChatPermissionMode(
        record.provider,
        fullAccess.get(record.provider) ? 'full-access' : 'ask',
        null
      )
    if (permissionMode) {
      records.set(id, { ...record, ...(saved !== undefined ? { options } : {}), permissionMode })
    }
  }
}
