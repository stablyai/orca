import { browserManager } from '../../guest-lifecycle/manager/browser-manager'
import { awaitWithSignal } from '../../client-pages/lifecycle/browser-client-page-freed-record'
import { wakeBrowserClientPage } from '../../client-pages/lifecycle/browser-client-page-memory-registry'
import type { PairedRuntimeBrowserClientHostRegistry } from './paired-runtime-browser-client-host-registry'
import { registerPairedRuntimeBrowserClientHostPageOpener } from './paired-runtime-browser-client-host-state'

export function openBrowserClientHostPagesFrom(
  hosts: Pick<PairedRuntimeBrowserClientHostRegistry, 'whenHostsPage'>
): void {
  registerPairedRuntimeBrowserClientHostPageOpener(async (environmentId, browserPageId, signal) => {
    if (!(await hosts.whenHostsPage(environmentId, browserPageId, signal))) {
      return false
    }
    // Recovered pages start without a guest; a live one has nothing to wake.
    const woken = wakeBrowserClientPage(browserPageId)
    return (
      (await awaitWithSignal(woken, signal)) ||
      browserManager.getGuestWebContentsId(browserPageId) !== null
    )
  })
}
