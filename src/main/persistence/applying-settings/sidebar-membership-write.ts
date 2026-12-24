import { persistedUIValuesEqual } from '../../../shared/collections/persisted-ui-equality'
import {
  normalizeProjectGroupMembershipOverrides,
  type MembershipWrite
} from '../../../shared/project/groups/project-group-membership-overrides'
import type { Store } from '../loading-store/store'
import { isWslMoveWindowWriteHeld } from '../moving-wsl-projects/quiescence/wsl-move-window-write-hold'

type Owner = Pick<Store, 'getUI' | 'updateUI' | 'flushPendingOrThrowAsync'>
const pending = new WeakMap<Owner, Promise<void>>()

// A WSL rewrite must see either the flushed edit or its completed rollback.
export function drainSidebarMemberships(store: Owner): Promise<void> {
  return pending.get(store) ?? Promise.resolve()
}

export function membershipHandler(store: Owner) {
  return (_event: unknown, write: MembershipWrite) => saveSidebarMemberships(store, write)
}

// All windows share this owner. Check the snapshot and apply it without yielding in between.
export function saveSidebarMemberships(store: Owner, write: MembershipWrite) {
  const save = (pending.get(store) ?? Promise.resolve()).then(async () => {
    if (isWslMoveWindowWriteHeld()) {
      throw new Error('Cannot change project groups while moving workspaces')
    }
    const current = store.getUI().projectGroupMembershipOverrides ?? []
    if (!persistedUIValuesEqual(current, write.expected)) {
      return { saved: false, entries: current }
    }
    const entries = normalizeProjectGroupMembershipOverrides(write.entries)
    if (!persistedUIValuesEqual(entries, write.entries)) {
      throw new Error('Invalid project group placement')
    }
    store.updateUI({ projectGroupMembershipOverrides: entries })
    try {
      await store.flushPendingOrThrowAsync({ drainToStableGeneration: false, trackedOnly: true })
    } catch (error) {
      if (persistedUIValuesEqual(store.getUI().projectGroupMembershipOverrides, entries)) {
        store.updateUI({ projectGroupMembershipOverrides: current })
      }
      throw error
    }
    return { saved: true, entries }
  })
  pending.set(
    store,
    save.then(
      () => {},
      () => {}
    )
  )
  return save
}
