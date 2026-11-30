import { describe, expect, it } from 'vitest'
import type {
  RuntimeMobileSessionTabsPublication,
  RuntimeMobileSessionTabsSnapshot
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { OrcaRuntimeWithSyncMobileSessionTabs } from './mobile-session-reconciliation'

function createPublication(
  index: number,
  terminalId = `term-${index}`,
  resolvesSessionTitle = true
): RuntimeMobileSessionTabsPublication {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture supplies the fields read by syncMobileSessionTabs.
  const tab = {
    id: terminalId,
    type: 'terminal',
    title: `Terminal ${index}`,
    resolvesSessionTitle
  } as unknown as RuntimeMobileSessionTabsSnapshot['tabs'][number]
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture supplies the fields read by syncMobileSessionTabs.
  return {
    worktree: `repo::/wt-${index}`,
    snapshotVersion: 1,
    publicationEpoch: 'gen-1',
    tabs: [tab]
  } as unknown as RuntimeMobileSessionTabsPublication
}

function createReconciliationHost() {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: prototype host invokes the real syncMobileSessionTabs with minimal collaborators.
  const host = Object.create(OrcaRuntimeWithSyncMobileSessionTabs.prototype) as {
    syncMobileSessionTabs: (
      snapshots: RuntimeMobileSessionTabsPublication[] | undefined,
      unchangedWorktreeIds?: string[],
      resyncWorktreeIds?: Set<string>,
      rendererGeneration?: string | null,
      publishedSnapshots?: RuntimeMobileSessionTabsPublication[]
    ) => Set<string>
    mobileSessionTabsByWorktree: Map<string, RuntimeMobileSessionTabsSnapshot>
    acceptedRendererMobileSnapshotByWorktree: Map<
      string,
      { titlePublisher?: { surfaceIds: Set<string>; windowId: number; rendererGeneration: string } }
    >
    removedMobileSessionWorktreeIds: Map<string, unknown>
    authoritativeWindowId: number
    offscreenBrowserBackend: null
    store: null
    nativeChatDraftResolutions: {
      reconcile: () => void
      applyFence: <T>(s: T) => T
    }
    mobileSessionTabsAgentStatusHeartbeat: { removeWorktree: () => void }
    hasAuthoritativeWindow: () => boolean
    restoreLivePairedRendererSessionOwnedMobileTerminals: () => void
    getWorkspaceSessionHydrationTargets: () => [string, null][]
    hydrateHeadlessMobileSessionTabsFromWorkspaceSession: () => void
    applyMobileSessionRetirementFences: <T>(s: T) => T
    releaseRuntimeSessionOwnershipForRendererRetiredTabs: () => void
    mergePreservedHeadlessMobileSessionTabs: <T>(s: T) => T
    buildPreservedHeadlessMobileSessionSnapshot: () => null
    storedMobileSnapshotHasStalePreservedTab: () => boolean
    cancelScheduledMobileSessionTabsChanged: () => void
    notifyMobileSessionTabsRemoved: () => void
  }

  host.mobileSessionTabsByWorktree = new Map()
  host.acceptedRendererMobileSnapshotByWorktree = new Map()
  host.removedMobileSessionWorktreeIds = new Map()
  host.authoritativeWindowId = 1
  host.offscreenBrowserBackend = null
  host.store = null
  host.nativeChatDraftResolutions = {
    reconcile: () => {},
    applyFence: (s) => s
  }
  host.mobileSessionTabsAgentStatusHeartbeat = { removeWorktree: () => {} }
  host.hasAuthoritativeWindow = () => true
  host.restoreLivePairedRendererSessionOwnedMobileTerminals = () => {}
  host.getWorkspaceSessionHydrationTargets = () => []
  host.hydrateHeadlessMobileSessionTabsFromWorkspaceSession = () => {}
  host.applyMobileSessionRetirementFences = (s) => s
  host.releaseRuntimeSessionOwnershipForRendererRetiredTabs = () => {}
  host.mergePreservedHeadlessMobileSessionTabs = (s) => s
  host.buildPreservedHeadlessMobileSessionSnapshot = () => null
  host.storedMobileSnapshotHasStalePreservedTab = () => false
  host.cancelScheduledMobileSessionTabsChanged = () => {}
  host.notifyMobileSessionTabsRemoved = () => {}
  return host
}

describe('syncMobileSessionTabs publishedSnapshots index contract', () => {
  it.each([50, 500])(
    'indexes publishedSnapshots in O(N) reads for %i workspaces instead of O(N^2) find scans',
    (n) => {
      const host = createReconciliationHost()
      const snapshots = Array.from({ length: n }, (_, i) => createPublication(i))
      let elementReads = 0
      const trackedPublished = new Proxy(snapshots, {
        get(target, prop, receiver) {
          if (typeof prop === 'string' && /^\d+$/.test(prop)) {
            elementReads += 1
          }
          return Reflect.get(target, prop, receiver)
        }
      })

      const changed = host.syncMobileSessionTabs(
        snapshots,
        [],
        new Set(),
        'gen-1',
        trackedPublished
      )

      expect(changed.size).toBe(n)
      // Before indexing, publishedSnapshots.find() ran n*(n+1)/2 reads (1,275 for 50; 125,250 for 500).
      expect(elementReads).toBe(n)
      const lastAccepted = host.acceptedRendererMobileSnapshotByWorktree.get(`repo::/wt-${n - 1}`)
      expect(lastAccepted?.titlePublisher?.windowId).toBe(1)
      expect(lastAccepted?.titlePublisher?.rendererGeneration).toBe('gen-1')
      expect([...(lastAccepted?.titlePublisher?.surfaceIds ?? [])]).toEqual([`term-${n - 1}`])
    }
  )
})
