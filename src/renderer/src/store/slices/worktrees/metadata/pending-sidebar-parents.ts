import {
  getWorktreeHostIdentity,
  type HostScopedWorktreeKey
} from '../../../../../../shared/worktree/host-qualified-identity'
import { getCyclicLineageChildKeys } from '../../../../../../shared/worktree/lineage/resolved-worktree-lineage'
import type { Worktree } from '../../../../../../shared/worktree/types'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '../../../workspaces/catalog/workspace-record-fields'
import type { WorktreeSliceGet, WorktreeSliceSet } from '../listing/worktree-slice-types'
import type { WorktreeSlice } from '../worktree-slice-contract'
import { buildRowsByHostIdentity } from './cross-store-lineage-records'

type PendingParent = {
  childInstanceId: Worktree['instanceId']
  parent: { identity: HostScopedWorktreeKey; instanceId: Worktree['instanceId'] } | null
  settled: Promise<void>
}

export type PendingSidebarParents = ReadonlyMap<HostScopedWorktreeKey, PendingParent>

function stillPresent(
  rows: ReadonlyMap<string, Worktree>,
  identity: string,
  instanceId: Worktree['instanceId']
): boolean {
  const row = rows.get(identity)
  return row !== undefined && row.instanceId === instanceId
}

export function overlayPendingSidebarParents(
  confirmed: ReadonlyMap<string, string>,
  rows: ReadonlyMap<string, Worktree>,
  pending: PendingSidebarParents | undefined
): ReadonlyMap<string, string> {
  if (!pending?.size) {
    return confirmed
  }
  const parents = new Map(confirmed)
  for (const [child, { childInstanceId, parent }] of pending) {
    if (!stillPresent(rows, child, childInstanceId)) {
      continue
    }
    if (!parent) {
      parents.delete(child)
    } else if (stillPresent(rows, parent.identity, parent.instanceId)) {
      parents.set(child, parent.identity)
    }
  }
  // A refresh can change an ancestor after the drop passed its cycle check.
  for (const child of getCyclicLineageChildKeys(parents)) {
    parents.delete(child)
  }
  return parents
}

export function createWithPendingSidebarParent(
  set: WorktreeSliceSet,
  get: WorktreeSliceGet
): WorktreeSlice['withPendingSidebarParent'] {
  return async (children, parent, save) => {
    const next = new Map(get().pendingSidebarParents)
    const previous = new Set<Promise<void>>()
    const { promise, resolve } = Promise.withResolvers<void>()
    const target = parent && {
      identity: getWorktreeHostIdentity(parent),
      instanceId: parent.instanceId
    }
    for (const child of children) {
      const key = getWorktreeHostIdentity(child)
      const earlier = next.get(key)
      if (earlier && earlier.settled !== promise) {
        previous.add(earlier.settled)
      }
      next.set(key, { childInstanceId: child.instanceId, parent: target, settled: promise })
    }
    set({ pendingSidebarParents: next })
    try {
      // Show the newest move now, but send overlapping drops in order.
      if (previous.size) {
        await Promise.all(previous)
        const state = get()
        const rows = buildRowsByHostIdentity(
          selectWorktreesByRepo(state),
          selectFolderWorkspaces(state)
        )
        if (
          (target && !stillPresent(rows, target.identity, target.instanceId)) ||
          children.some(
            (child) => !stillPresent(rows, getWorktreeHostIdentity(child), child.instanceId)
          )
        ) {
          return
        }
      }
      await save()
    } finally {
      resolve()
      set((state) => {
        const remaining = new Map(state.pendingSidebarParents)
        for (const [key, entry] of remaining) {
          if (entry.settled === promise) {
            remaining.delete(key)
          }
        }
        return remaining.size === state.pendingSidebarParents.size
          ? state
          : { pendingSidebarParents: remaining }
      })
    }
  }
}
