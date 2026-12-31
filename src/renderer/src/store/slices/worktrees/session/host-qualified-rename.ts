import { getWorktreeIdFromVisitKey } from '@/lib/workspace/activation/worktree-visit-recency'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import {
  composeWorktreeHostIdentity,
  parseWorktreeHostIdentity
} from '#shared/worktree/host-qualified-identity'
import type { AppState } from '../../../types'

/**
 * Moves a renamed worktree's `${host}|${id}` and bare entries, keeping each host prefix so host
 * twins never merge. With `hostId`, only that host's entry moves.
 */
export function rekeyHostQualifiedEntries<R extends Readonly<Record<string, unknown>>>(
  record: R,
  oldWorktreeId: string,
  newWorktreeId: string,
  hostId?: ExecutionHostId
): R {
  const moved = Object.keys(record ?? {}).filter((key) =>
    hostId
      ? key === composeWorktreeHostIdentity(hostId, oldWorktreeId)
      : getWorktreeIdFromVisitKey(key) === oldWorktreeId
  )
  if (moved.length === 0) {
    return record
  }
  const next: Record<string, unknown> = { ...record }
  for (const key of moved) {
    next[`${key.slice(0, key.length - oldWorktreeId.length)}${newWorktreeId}`] = record[key]
    delete next[key]
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only keys changed, each to the same key form with the new id.
  return next as R
}

/** The unread provenance of a renamed worktree; unchanged records are left out. */
export function renameWorkspaceUnreadState(
  s: AppState,
  oldWorktreeId: string,
  newWorktreeId: string,
  hostId?: ExecutionHostId
): Partial<AppState> {
  const rekey = <R extends Readonly<Record<string, unknown>>>(record: R): R =>
    rekeyHostQualifiedEntries(record, oldWorktreeId, newWorktreeId, hostId)
  const raised = rekey(s.workspaceUnreadRaisedByMarkers)
  const marked = rekey(s.workspacesMarkedUnreadByUser)
  const readElsewhere = Object.entries(s.unreadMarkersReadElsewhere ?? {}).flatMap(
    ([markerKey, identities]) => {
      const entries = Object.fromEntries([...(identities ?? [])].map((key) => [key, true]))
      const renamed = rekey(entries)
      return renamed === entries
        ? []
        : [
            [
              markerKey,
              new Set(Object.keys(renamed).flatMap((key) => parseWorktreeHostIdentity(key) ?? []))
            ] as const
          ]
    }
  )
  return {
    ...(raised !== s.workspaceUnreadRaisedByMarkers
      ? { workspaceUnreadRaisedByMarkers: raised }
      : {}),
    ...(marked !== s.workspacesMarkedUnreadByUser ? { workspacesMarkedUnreadByUser: marked } : {}),
    ...(readElsewhere.length > 0
      ? {
          unreadMarkersReadElsewhere: {
            ...s.unreadMarkersReadElsewhere,
            ...Object.fromEntries(readElsewhere)
          }
        }
      : {})
  }
}
