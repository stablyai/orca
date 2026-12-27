import type { ChatHost } from '../chat-deletion/orca-chat-delete'

/** The workspaces the chat's sessions are filed under, other than `toWorkspaceId`; null when one is gone. */
export function sourceWorkspaceIds(
  host: ChatHost,
  sessionIds: readonly string[],
  toWorkspaceId: string
): Set<string> | null {
  const from = new Set<string>()
  for (const id of sessionIds) {
    const record = host.deps.store.getRecord(id)
    if (!record) {
      return null
    }
    if (record.location.workspaceId !== toWorkspaceId) {
      from.add(record.location.workspaceId)
    }
  }
  return from
}
