import { getWorktreeIdFromVisitKey } from '@/lib/workspace/activation/worktree-visit-recency'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import {
  composeWorktreeHostIdentity,
  parseWorktreeHostIdentity
} from '#shared/worktree/host-qualified-identity'
import type { AppState } from '../../../types'

/**
 * A renamed worktree's `${host}|${id}` or bare key under its new id, keeping the host prefix so host
 * twins never merge; any other key unchanged. With `hostId`, only that host's key changes.
 */
export function renameHostQualifiedKey(
  key: string,
  oldWorktreeId: string,
  newWorktreeId: string,
  hostId?: ExecutionHostId
): string {
  const renames = hostId
    ? key === composeWorktreeHostIdentity(hostId, oldWorktreeId)
    : getWorktreeIdFromVisitKey(key) === oldWorktreeId
  return renames ? `${key.slice(0, key.length - oldWorktreeId.length)}${newWorktreeId}` : key
}

export function rekeyHostQualifiedEntries<R extends Readonly<Record<string, unknown>>>(
  record: R,
  oldWorktreeId: string,
  newWorktreeId: string,
  hostId?: ExecutionHostId
): R {
  let next: Record<string, unknown> | undefined
  for (const [key, value] of Object.entries(record ?? {})) {
    const renamed = renameHostQualifiedKey(key, oldWorktreeId, newWorktreeId, hostId)
    if (renamed !== key) {
      next ??= { ...record }
      next[renamed] = value
      delete next[key]
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only keys changed, each to the same key form with the new id.
  return (next as R | undefined) ?? record
}

/** Back and Forward entries of a renamed worktree, which would otherwise be skipped as gone. */
export function renameNavHistory(
  { worktreeNavHistory: history }: Pick<AppState, 'worktreeNavHistory'>,
  oldWorktreeId: string,
  newWorktreeId: string,
  hostId?: ExecutionHostId
): Partial<Pick<AppState, 'worktreeNavHistory'>> {
  const next = (history ?? []).map((entry) =>
    typeof entry === 'string'
      ? renameHostQualifiedKey(entry, oldWorktreeId, newWorktreeId, hostId)
      : entry
  )
  return next.some((entry, index) => entry !== history[index]) ? { worktreeNavHistory: next } : {}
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
      const keys = [...(identities ?? [])]
      const renamed = keys.map((key) =>
        renameHostQualifiedKey(key, oldWorktreeId, newWorktreeId, hostId)
      )
      return renamed.every((key, index) => key === keys[index])
        ? []
        : [
            [
              markerKey,
              new Set(renamed.flatMap((key) => parseWorktreeHostIdentity(key) ?? []))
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
