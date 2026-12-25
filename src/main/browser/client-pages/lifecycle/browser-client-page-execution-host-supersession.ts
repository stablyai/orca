import type { BrowserClientPageNetworkRoute } from '../../network/client-routes/browser-client-page-network-route'
import { BrowserClientPageCommandError } from '../execution/browser-client-page-command-failure'
import type { BrowserClientRetainedPage } from './browser-client-page-retained-state'

type SupersedingRoute = Pick<BrowserClientPageNetworkRoute, 'key' | 'executionHostIdentity'>

/** Reject waking a freed page whose saved route conflicts with a live page on the same host. */
export function assertExecutionHostRouteNotSuperseded(
  pages: Iterable<BrowserClientRetainedPage>,
  route: SupersedingRoute
): void {
  for (const page of pages) {
    if (
      page.route.executionHostIdentity === route.executionHostIdentity &&
      page.route.key !== route.key &&
      !page.cleanup?.nativeNetworkRetired?.()
    ) {
      throw new BrowserClientPageCommandError('browser_client_page_execution_host_stale')
    }
  }
}

/** Pass a started route: older generations share its partition’s single proxy endpoint. */
export async function retireSupersededExecutionHostPages(
  pages: Iterable<BrowserClientRetainedPage>,
  route: SupersedingRoute,
  retirePage: (browserPageId: string, pageHostGeneration: number) => Promise<boolean>
): Promise<void> {
  const failures: unknown[] = []
  // Snapshot because retiring pages mutates the source index.
  const retained = Array.from(pages)
  for (const page of retained) {
    if (
      page.route.executionHostIdentity !== route.executionHostIdentity ||
      page.route.key === route.key ||
      page.cleanup?.nativeNetworkRetired?.()
    ) {
      continue
    }
    try {
      await retirePage(page.inventory.browserPageId, page.generation)
    } catch (error) {
      if (!page.cleanup?.nativeNetworkRetired?.()) {
        failures.push(error)
      }
    }
  }
  if (failures.length > 0) {
    throw new AggregateError(failures, 'Browser client page execution host supersession failed')
  }
}
