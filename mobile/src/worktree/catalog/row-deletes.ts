import { useSyncExternalStore } from 'react'
import { getWorktreeRowIdentity } from '../row-presentation/worktree-host-row-identity'
import type { Worktree } from '../workspace-list/workspace-list-types'
import { acceptRowWrite } from './accepted-row-writes'

/** A computer's rows this phone is deleting, by identity, with the accepted delete's number, Infinity until
 *  then: only a list read after it may show the row again. */
export type RowDeletes = ReadonlyMap<string, number>

// For every list of the page, and longer than the screen the delete started on.
let deletesByHost: ReadonlyMap<string, RowDeletes> = new Map()
const listeners = new Set<() => void>()

export function markRowDelete(
  hostId: string,
  row: Worktree,
  state: 'asked' | 'accepted' | 'failed'
): void {
  const deletes = new Map(deletesByHost.get(hostId))
  const identity = getWorktreeRowIdentity(row)
  if (state === 'failed') {
    deletes.delete(identity)
  } else {
    deletes.set(identity, state === 'accepted' ? acceptRowWrite() : Infinity)
  }
  deletesByHost = new Map(deletesByHost).set(hostId, deletes)
  listeners.forEach((listener) => listener())
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export const rowDeletes = (): ReadonlyMap<string, RowDeletes> => deletesByHost

export const useRowDeletes = () => useSyncExternalStore(subscribe, rowDeletes, rowDeletes)

/** `writesSeen`: the last accepted write these rows were read after, by server when each was read on its own.
 *  `hostId`: the server they are all on. */
export function withoutDeletedRows(
  rows: readonly Worktree[],
  deletes: RowDeletes | undefined,
  writesSeen: number | Readonly<Record<string, number>> = 0,
  hostId?: Worktree['hostId']
): readonly Worktree[] {
  if (!deletes?.size) {
    return rows
  }
  const isListed = (row: Worktree): boolean => {
    const identity = { worktreeId: row.worktreeId, hostId: hostId ?? row.hostId }
    const seen = typeof writesSeen === 'number' ? writesSeen : writesSeen[identity.hostId ?? '']
    return (deletes.get(getWorktreeRowIdentity(identity)) ?? 0) <= (seen ?? 0)
  }
  return rows.every(isListed) ? rows : rows.filter(isListed)
}
