import type { BrowserClientPageAuthorityIdentity } from '../../client-pages/execution/browser-client-page-command-executor-dependencies'
import { getBrowserClientHostId } from './browser-client-host-id'
import type { BrowserPageCreationPlacement } from '#shared/browser/client-hosting/browser-client-host-placement'

export type ClientHostRouteIdentity = BrowserClientPageAuthorityIdentity & {
  orcaProfileId: string
  /** The pairing it was made for; during a re-pair the registry already names the next one. */
  pairingRevision: number
  /** Pairs with `authorityConnectionIdentity` and `pairingAuthorityConnectionIdentity`. */
  executionHostIdentity: string
  /** Pairs with `legacyAuthorityConnectionIdentity`, naming the partition an older build populated. */
  legacyExecutionHostIdentity: string
  storageScope: string
}

let activeOrcaProfileId: string | null = null
// Storage operations need a route identity even without an open page.
export const clientHostRouteIdentities = new Map<string, ClientHostRouteIdentity>()
let hostPageQuery: ((environmentId: string | null, browserPageId: string) => boolean) | null = null
let placeNextTab: ((environmentId: string) => Promise<BrowserPageCreationPlacement>) | null = null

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

export function registerPairedRuntimeBrowserNextTabPlacement(
  place: (environmentId: string) => Promise<BrowserPageCreationPlacement>
): void {
  placeNextTab = place
}

/**
 * Settings names no page, so it works on the jar of the server's next tab; null when the server draws that tab.
 * Asking makes this desktop the host, as opening the tab would. A server that can't be asked keeps its last jar,
 * unless the setting gives it the tab and its last answer said it can stream one.
 */
export async function nextTabClientRouteIdentity(
  environmentId: string
): Promise<ClientHostRouteIdentity | null> {
  const placement = await placeNextTab?.(environmentId).catch(() => null)
  return placement?.kind === 'server'
    ? null
    : getPairedRuntimeBrowserClientRouteIdentity(environmentId)
}

export function pairedRuntimeBrowserClientHostId(environmentId: string): string | null {
  return clientHostRouteIdentities.has(environmentId) ? getBrowserClientHostId() : null
}

export function registerPairedRuntimeBrowserClientHostPageQuery(
  query: (environmentId: string | null, browserPageId: string) => boolean
): void {
  hostPageQuery = query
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

export function pairedRuntimeBrowserClientHostsAnyPage(browserPageId: string): boolean {
  return hostPageQuery ? hostPageQuery(null, browserPageId) : false
}
