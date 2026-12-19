import { parseExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { isSharedBotHost } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'

/** Preserves this desktop's local unread flags and drops host flags on shared-bot catalog refreshes. */
export function preserveLocalSharedUnread<T extends { id: string; isUnread?: boolean }>(
  hostId: string | undefined,
  fetched: T[],
  previous: readonly T[] | undefined,
  matchesHost: (row: T) => boolean
): T[] {
  const parsed = parseExecutionHostId(hostId)?.id
  if (!parsed || !isSharedBotHost(parsed)) {
    return fetched
  }
  const localUnread = new Set(
    (previous ?? []).filter((row) => row.isUnread && matchesHost(row)).map((row) => row.id)
  )
  return fetched.map((row) => {
    const isUnread = localUnread.has(row.id)
    return row.isUnread === isUnread ? row : { ...row, isUnread }
  })
}

/** True when a workspace write touches only local unread/activity fields, never host metadata. */
export function isLocalSharedUnreadUpdate(updates: Record<string, unknown>): boolean {
  const keys = Object.keys(updates).filter((key) => updates[key] !== undefined)
  return keys.length > 0 && keys.every((key) => key === 'isUnread' || key === 'lastActivityAt')
}
