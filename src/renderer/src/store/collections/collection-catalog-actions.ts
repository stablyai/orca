import type { StateCreator } from 'zustand'
import type { AppState } from '../types'
import type { Collection } from '../../../../shared/collection-types'
import { callRuntimeRpc } from '../../runtime/rpc/calls/runtime-rpc-call'
import { getRuntimeTargetHostId } from '../../runtime/rpc/targets/runtime-client-target'
import { defaultScopeHost } from '../../runtime/hosts/selection/default-creation-host'
import {
  claimHostCatalogFence,
  isHostCatalogFenceCurrent
} from '../host-catalog/host-catalog-fence'
import type { RepoSlice } from '../repos/repo-state'

export function createCollectionCatalogActions(
  set: Parameters<StateCreator<AppState>>[0],
  get: Parameters<StateCreator<AppState>>[1]
): Pick<RepoSlice, 'fetchCollections'> {
  return {
    fetchCollections: async () => {
      const target = defaultScopeHost(get().settings)
      const fence = claimHostCatalogFence(get, 'collections', target)
      const collectionsHostId = getRuntimeTargetHostId(target)
      // Why: state is replace-not-merge, so the focused host must still be the fetched one.
      const isFetchCurrent = (): boolean =>
        isHostCatalogFenceCurrent(get, fence) &&
        getRuntimeTargetHostId(defaultScopeHost(get().settings)) ===
          getRuntimeTargetHostId(fence.target)
      try {
        const collections =
          target.kind === 'local'
            ? await window.api.collections.list()
            : (
                await callRuntimeRpc<{ collections: Collection[] }>(
                  target,
                  'collection.list',
                  undefined,
                  { timeoutMs: 15_000, reuseRecentCompatibilityFailure: true }
                )
              ).collections
        set((current) => (isFetchCurrent() ? { collections, collectionsHostId } : current))
      } catch (err) {
        // Why: older paired runtimes predate collection.* methods; show none, not the last host's.
        console.warn('Failed to fetch collections:', err)
        set((current) => (isFetchCurrent() ? { collections: [], collectionsHostId } : current))
      }
    }
  }
}
