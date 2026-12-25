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
type BrowserClientHostAccess = {
  hostsPage: (environmentId: string | null, browserPageId: string) => boolean
  retireEnvironment: (environmentId: string, error: Error) => Promise<boolean>
}
let browserClientHostAccess: BrowserClientHostAccess | null = null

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

export function registerPairedRuntimeBrowserClientHostAccess(
  access: BrowserClientHostAccess
): void {
  browserClientHostAccess = access
}

export async function retireLoadedPairedRuntimeBrowserClientHost(
  environmentId: string
): Promise<void> {
  try {
    await browserClientHostAccess?.retireEnvironment(
      environmentId,
      new Error('Runtime environment transport was invalidated')
    )
  } catch (error) {
    console.warn('[runtime-environments] browser client host retirement failed:', error)
  }
}

export function pairedRuntimeBrowserClientHostsPage(
  environmentId: string,
  browserPageId: string
): boolean {
  return browserClientHostAccess?.hostsPage(environmentId, browserPageId) ?? false
}

export function pairedRuntimeBrowserClientHostsAnyPage(browserPageId: string): boolean {
  return browserClientHostAccess?.hostsPage(null, browserPageId) ?? false
}
