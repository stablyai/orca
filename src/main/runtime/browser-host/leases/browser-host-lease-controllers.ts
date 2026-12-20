import { BROWSER_CLIENT_AUTOMATION_HOST_CAPABILITY } from '../../../../shared/browser/client-hosting/browser-client-automation-protocol'
import type { BrowserClientHostedPageInventory } from '../../../../shared/browser/client-hosting/browser-client-host-protocol'
import { BrowserHostPageInitializations } from '../client-pages/browser-host-page-initialization'
import { BrowserHostPageReconciliationOrchestrator } from '../reconciliation/browser-host-page-reconciliation-orchestration'
import {
  activeBrowserDesktopDeviceIds,
  BROWSER_HOST_WEBVIEW_CAPABILITY
} from './browser-host-capability-selection'
import { BrowserHostLeaseReconnectController } from './browser-host-lease-reconnect'
import type { BrowserHostLeaseRegistry } from './browser-host-lease-registry'
import {
  browserHostLeaseKey,
  type BrowserHostLeaseIdentity,
  type BrowserHostLeaseState
} from './browser-host-lease-records'
import type { BrowserHostPagePlacementRegistry } from '../reconciliation/browser-host-page-placement'
import type { BrowserClientPageExecutionHostGrant } from '../client-pages/browser-host-client-page-creation'
import type { BrowserHostFenceReason } from './browser-host-lease-fence'
import type { BrowserHostTunnelRegistry } from './browser-host-tunnel-registry'

const activePairedPageHostsByRegistry = new WeakMap<object, ReadonlySet<string>>()
const leasesByRegistry = new WeakMap<object, ReadonlyMap<string, BrowserHostLeaseState>>()

/** Active or reconnecting owner desktop devices for a real lease registry. */
export function activeBrowserDesktopDeviceIdsForRegistry(registry: object): Set<string> {
  const leases = leasesByRegistry.get(registry)
  return leases ? activeBrowserDesktopDeviceIds(leases) : new Set()
}

function isCapablePairedPageHost(state: BrowserHostLeaseState): boolean {
  return (
    state.status === 'active' &&
    !state.lease.teammate &&
    state.lease.hostCapabilities.includes(BROWSER_HOST_WEBVIEW_CAPABILITY) &&
    state.lease.hostCapabilities.includes(BROWSER_CLIENT_AUTOMATION_HOST_CAPABILITY)
  )
}

/** O(1) active paired-host check for real registries; undefined for structural test doubles. */
export function hasActivePairedPageHost(
  registry: Pick<BrowserHostLeaseRegistry, 'select'>
): boolean | undefined {
  const hosts = activePairedPageHostsByRegistry.get(registry)
  return hosts ? hosts.size > 0 : undefined
}

export function createBrowserHostLeaseControllers(
  registry: Pick<
    BrowserHostLeaseRegistry,
    'authorityRuntimeId' | 'authorityEpoch' | 'completePageRetirement' | 'requireLease'
  >,
  placements: BrowserHostPagePlacementRegistry,
  grants: Map<string, BrowserClientPageExecutionHostGrant>,
  dependencies: {
    leases: Map<string, BrowserHostLeaseState>
    tunnels: BrowserHostTunnelRegistry
    initializationChanged?: (page: { browserPageId: string; workspaceId: string }) => void
    reconnectGraceMs?: number
    fence(state: BrowserHostLeaseState, reason: BrowserHostFenceReason): void
  }
) {
  const initializations = new BrowserHostPageInitializations(
    {
      placements,
      grants,
      retirePlacement: (id, placement) => {
        registry.completePageRetirement(placements.beginPageRetirement(id, placement))
      }
    },
    (state) => {
      if (registry.requireLease(state.lease) !== state.lease) {
        throw new Error('browser_host_lease_stale')
      }
    },
    (state) => dependencies.fence(state, 'released'),
    dependencies.initializationChanged
  )
  const activePairedPageHosts = new Set<string>()
  activePairedPageHostsByRegistry.set(registry, activePairedPageHosts)
  leasesByRegistry.set(registry, dependencies.leases)
  const reconciliations = new BrowserHostPageReconciliationOrchestrator(registry, placements)
  const fenceReconciliation = (state: BrowserHostLeaseState): void => {
    const key = browserHostLeaseKey(state.lease)
    if (dependencies.leases.get(key) === state) {
      activePairedPageHosts.delete(key)
    }
    initializations.fence(state)
    reconciliations.fence(state)
  }
  const reconnects = new BrowserHostLeaseReconnectController({
    graceMs: dependencies.reconnectGraceMs ?? 15_000,
    leasesByKey: dependencies.leases,
    fenceReconciliation,
    fenceLease: dependencies.fence,
    fenceRoute: (state, reason) => dependencies.tunnels.fence(state, reason)
  })
  return {
    initializations,
    reconciliations,
    reconnects,
    fenceReconciliation,
    sealInitializations: (
      identity: BrowserHostLeaseIdentity & { connectionId?: string },
      blocked: boolean
    ) => {
      const state = dependencies.leases.get(browserHostLeaseKey(identity))
      if (
        !state ||
        state.status !== 'active' ||
        state.lease.authorityEpoch !== identity.authorityEpoch ||
        state.lease.browserHostGeneration !== identity.browserHostGeneration ||
        state.lease.pairedDeviceId !== identity.pairedDeviceId
      ) {
        return
      }
      initializations.sealAttach(state, blocked, identity.connectionId)
    },
    observeInventory:
      (complete: () => void) =>
      (
        state: BrowserHostLeaseState,
        inventory: readonly BrowserClientHostedPageInventory[] | undefined
      ) => {
        const key = browserHostLeaseKey(state.lease)
        if (isCapablePairedPageHost(state)) {
          activePairedPageHosts.add(key)
        } else {
          activePairedPageHosts.delete(key)
        }
        initializations.observeAttach(state, inventory, complete)
        reconciliations.observeInventory(state)
      }
  }
}
