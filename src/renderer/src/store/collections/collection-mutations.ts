import type { StateCreator } from 'zustand'
import type { AppState } from '../types'
import type { Collection } from '../../../../shared/collection-types'
import { callRuntimeRpc } from '../../runtime/rpc/calls/runtime-rpc-call'
import { ipcOrRuntimeTargetForHostId } from '../../runtime/rpc/targets/runtime-client-target'
import type { RepoSlice } from '../repos/repo-state'
import { selectWorktreesByRepo } from '../workspaces/catalog/workspace-record-fields'

// Why: collections belong to the catalog's host, which can lag the focused host during a switch;
// mutations go there (none before it loads) and land only if that catalog is still showing.
function catalogTarget(state: AppState) {
  const hostId = state.collectionsHostId
  const target = hostId ? ipcOrRuntimeTargetForHostId(hostId) : null
  return target ? { hostId, target } : null
}

export function createCollectionMutationActions(
  set: Parameters<StateCreator<AppState>>[0],
  get: Parameters<StateCreator<AppState>>[1]
): Pick<RepoSlice, 'createCollection' | 'updateCollection' | 'deleteCollection'> {
  return {
    createCollection: async (name) => {
      const catalog = catalogTarget(get())
      if (!catalog) {
        return null
      }
      const { hostId, target } = catalog
      try {
        const collection =
          target.kind === 'local'
            ? await window.api.collections.create({ name })
            : (
                await callRuntimeRpc<{ collection: Collection }>(
                  target,
                  'collection.create',
                  { name },
                  { timeoutMs: 15_000 }
                )
              ).collection
        if (!collection) {
          return null
        }
        // Why: a catalog load that raced this create may already list it.
        set((s) =>
          s.collectionsHostId === hostId &&
          !s.collections.some((entry) => entry.id === collection.id)
            ? { collections: [...s.collections, collection] }
            : s
        )
        return collection
      } catch (err) {
        console.error('Failed to create collection:', err)
        return null
      }
    },

    updateCollection: async (collectionId, updates) => {
      const catalog = catalogTarget(get())
      if (!catalog) {
        return null
      }
      const { hostId, target } = catalog
      try {
        const updated =
          target.kind === 'local'
            ? await window.api.collections.update({ collectionId, updates })
            : (
                await callRuntimeRpc<{ collection: Collection | null }>(
                  target,
                  'collection.update',
                  { collectionId, updates },
                  { timeoutMs: 15_000 }
                )
              ).collection
        if (updated) {
          set((s) =>
            s.collectionsHostId === hostId
              ? {
                  collections: s.collections.map((collection) =>
                    collection.id === collectionId ? updated : collection
                  )
                }
              : s
          )
        }
        return updated
      } catch (err) {
        console.error('Failed to update collection:', err)
        return null
      }
    },

    deleteCollection: async (collectionId) => {
      const catalog = catalogTarget(get())
      if (!catalog) {
        return false
      }
      const { hostId, target } = catalog
      try {
        const deleted =
          target.kind === 'local'
            ? await window.api.collections.delete({ collectionId })
            : (
                await callRuntimeRpc<{ deleted: boolean }>(
                  target,
                  'collection.delete',
                  { collectionId },
                  { timeoutMs: 15_000 }
                )
              ).deleted
        if (deleted && get().collectionsHostId === hostId) {
          // Why: mirror the server-side strip now; computed outside set() so the updater stays pure.
          const collectionGroupPrefix = `collection:${collectionId}`
          const state = get()
          const nextWorktreesByRepo = Object.fromEntries(
            Object.entries(selectWorktreesByRepo(state)).map(([repoId, worktrees]) => [
              repoId,
              worktrees.some((worktree) => worktree.collectionIds?.includes(collectionId))
                ? worktrees.map((worktree) =>
                    worktree.collectionIds?.includes(collectionId)
                      ? {
                          ...worktree,
                          collectionIds: worktree.collectionIds.filter((id) => id !== collectionId)
                        }
                      : worktree
                  )
                : worktrees
            ])
          )
          const nextCollapsedGroups = new Set(
            [...state.collapsedGroups].filter(
              (key) => key !== collectionGroupPrefix && !key.startsWith(`${collectionGroupPrefix}:`)
            )
          )
          const collapsedGroupsChanged = nextCollapsedGroups.size !== state.collapsedGroups.size
          set((s) => ({
            collections: s.collections.filter((collection) => collection.id !== collectionId),
            worktreesByRepo: nextWorktreesByRepo,
            ...(collapsedGroupsChanged ? { collapsedGroups: nextCollapsedGroups } : {})
          }))
          if (collapsedGroupsChanged) {
            window.api.ui.set({ collapsedGroups: [...nextCollapsedGroups] }).catch(console.error)
          }
        }
        return deleted
      } catch (err) {
        console.error('Failed to delete collection:', err)
        return false
      }
    }
  }
}
