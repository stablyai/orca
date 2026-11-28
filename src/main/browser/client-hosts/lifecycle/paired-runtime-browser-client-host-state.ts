import type { BrowserClientPageAuthorityIdentity } from '../../client-pages/execution/browser-client-page-command-executor-dependencies'
import { getBrowserClientHostId } from './browser-client-host-id'

export type ClientHostRouteIdentity = BrowserClientPageAuthorityIdentity & {
  orcaProfileId: string
  /** Pairs with `authorityConnectionIdentity` and `pairingAuthorityConnectionIdentity`. */
  executionHostIdentity: string
  /** Pairs with `legacyAuthorityConnectionIdentity`, naming the partition an older build populated. */
  legacyExecutionHostIdentity: string
  storageScope: string
}

let activeOrcaProfileId: string | null = null
// Storage operations need a route identity even without an open page.
export const clientHostRouteIdentities = new Map<string, ClientHostRouteIdentity>()
let hostPageQuery: ((environmentId: string, browserPageId: string) => boolean) | null = null
let currentLeases: () => ReadonlyMap<string, object> = () => new Map()

export function configurePairedRuntimeBrowserClientHostsForOrcaProfile(options: {
  orcaProfileId: string
}): void {
  if (activeOrcaProfileId && activeOrcaProfileId !== options.orcaProfileId) {
    throw new Error('paired_runtime_browser_client_host_profile_conflict')
  }
  activeOrcaProfileId = options.orcaProfileId
}

export function getActivePairedRuntimeBrowserOrcaProfileId(): string | null {
  return activeOrcaProfileId
}

export function getPairedRuntimeBrowserClientRouteIdentity(
  environmentId: string
): ClientHostRouteIdentity | null {
  return clientHostRouteIdentities.get(environmentId) ?? null
}

export function pairedRuntimeBrowserClientHostId(environmentId: string): string | null {
  return clientHostRouteIdentities.has(environmentId) ? getBrowserClientHostId() : null
}

export function registerPairedRuntimeBrowserClientHostPageQuery(
  query: (environmentId: string, browserPageId: string) => boolean
): void {
  hostPageQuery = query
}

/** The lease registry lives in the lazily loaded runtime; it reports its leases here once loaded. */
export function registerPairedRuntimeBrowserClientHostLeaseQuery(
  query: () => ReadonlyMap<string, object>
): void {
  currentLeases = query
}

/** Servers this desktop holds a browser client host lease or route for. */
export function listPairedRuntimeBrowserClientHostEnvironmentIds(): string[] {
  return [...new Set([...clientHostRouteIdentities.keys(), ...currentLeases().keys()])]
}

/** The route and lease a server holds right now, so a later retirement touches only these and
 *  never what a same-id re-add starts in the meantime. */
export type PairedRuntimeBrowserClientHostIncarnation = {
  route: ClientHostRouteIdentity | undefined
  lease: object | undefined
}

export function capturePairedRuntimeBrowserClientHostIncarnations(
  environmentIds: Iterable<string>
): Map<string, PairedRuntimeBrowserClientHostIncarnation> {
  const leases = currentLeases()
  const captured = new Map<string, PairedRuntimeBrowserClientHostIncarnation>()
  for (const environmentId of environmentIds) {
    const route = clientHostRouteIdentities.get(environmentId)
    const lease = leases.get(environmentId)
    if (route || lease) {
      captured.set(environmentId, { route, lease })
    }
  }
  return captured
}

/** Forgets a server's route identity only while it is still the captured one; true when it did. */
export function forgetCapturedPairedRuntimeBrowserClientRoute(
  environmentId: string,
  route: ClientHostRouteIdentity | undefined
): boolean {
  return (
    route !== undefined &&
    clientHostRouteIdentities.get(environmentId) === route &&
    clientHostRouteIdentities.delete(environmentId)
  )
}

export function hasLoadedPairedRuntimeBrowserClientHosts(): boolean {
  return hostPageQuery !== null
}

export function pairedRuntimeBrowserClientHostsPage(
  environmentId: string,
  browserPageId: string
): boolean {
  return hostPageQuery ? hostPageQuery(environmentId, browserPageId) : false
}
