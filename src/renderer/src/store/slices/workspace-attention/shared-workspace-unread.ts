import { parseExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { isSharedBotHost } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'

/** Preserves this desktop's local unread flags and newer activity stamps on shared-bot catalog refreshes. */
export function preserveLocalSharedUnread<
  T extends { id: string; isUnread?: boolean; lastActivityAt?: number }
>(
  hostId: string | undefined,
  fetched: T[],
  previous: readonly T[] | undefined,
  matchesHost: (row: T) => boolean
): T[] {
  const parsed = parseExecutionHostId(hostId)?.id
  if (!parsed || !isSharedBotHost(parsed)) {
    return fetched
  }
  const localById = new Map<string, T>()
  for (const row of previous ?? []) {
    if (matchesHost(row)) {
      localById.set(row.id, row)
    }
  }
  return fetched.map((row) => {
    const prior = localById.get(row.id)
    const isUnread = Boolean(prior?.isUnread)
    const keepActivity =
      prior?.lastActivityAt !== undefined &&
      (row.lastActivityAt === undefined || prior.lastActivityAt > row.lastActivityAt)
    if (row.isUnread === isUnread && !keepActivity) {
      return row
    }
    return {
      ...row,
      isUnread,
      ...(keepActivity ? { lastActivityAt: prior.lastActivityAt } : {})
    }
  })
}

/** True when a workspace write touches only local unread/activity fields, never host metadata. */
export function isLocalSharedUnreadUpdate(updates: Record<string, unknown>): boolean {
  const keys = Object.keys(updates).filter((key) => updates[key] !== undefined)
  return keys.length > 0 && keys.every((key) => key === 'isUnread' || key === 'lastActivityAt')
}
