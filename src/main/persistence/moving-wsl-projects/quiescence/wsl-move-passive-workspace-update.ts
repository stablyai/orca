// Background bookkeeping can defer quietly; user edits must refuse.
const PASSIVE_WORKSPACE_UPDATE_KEYS: ReadonlySet<string> = new Set(['isUnread', 'lastActivityAt'])

export type WslMoveProjectUpdate = Readonly<Record<string, unknown>> & {
  readonly isUnread?: boolean
  readonly lastActivityAt?: number
}

// Activity stamps and read clears are passive; an unread raise must refuse, never vanish.
export function isPassiveWorkspaceUpdate(updates: WslMoveProjectUpdate): boolean {
  const keys = Object.keys(updates)
  if (keys.length === 0 || !keys.every((key) => PASSIVE_WORKSPACE_UPDATE_KEYS.has(key))) {
    return false
  }
  return updates.isUnread !== true && ('lastActivityAt' in updates || updates.isUnread === false)
}
