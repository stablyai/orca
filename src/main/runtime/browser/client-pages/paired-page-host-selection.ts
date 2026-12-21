import { BrowserError } from '../../../browser/browser-error'
import { BROWSER_CLIENT_AUTOMATION_HOST_CAPABILITY } from '../../../../shared/browser/client-hosting/browser-client-automation-protocol'
import {
  BROWSER_HOST_WEBVIEW_CAPABILITY,
  BrowserHostAmbiguousError
} from '../../browser-host/leases/browser-host-capability-selection'
import { hasActivePairedPageHost } from '../../browser-host/leases/browser-host-lease-controllers'
import type { BrowserHostLease } from '../../browser-host/leases/browser-host-lease-records'
import type { BrowserHostLeaseRegistry } from '../../browser-host/leases/browser-host-lease-registry'
import { BrowserHostUnresponsiveError } from '../../browser-host/leases/browser-host-request-registry'
import type { RuntimeBrowserCommandHost } from '../commands/browser-command-contracts'
import { untilAborted } from '../commands/browser-page-admission-cancel'
import { unresponsiveHostMessage } from './browser-client-page-refusal-copy'

export const BROWSER_HOST_UNAVAILABLE_MESSAGE =
  'No paired Quibo desktop is hosting browser pages for this server. Keep a Quibo desktop paired with this server connected, then retry. If it renders remote pages on the server, set Settings › Browser › Remote server workspaces to "This device". Older desktops host only after you open a browser tab in one of this server\'s workspaces.'

export type PairedPageHostSource = Pick<
  RuntimeBrowserCommandHost,
  | 'getBrowserHostLeaseRegistry'
  | 'getBrowserHostRequestRegistry'
  | 'getPairedDeviceName'
  | 'getRuntimeBrowserPageRegistry'
>

/** Ambiguous selection still counts as an available paired host. */
export function hasPairedPageHost(
  host: Pick<PairedPageHostSource, 'getBrowserHostLeaseRegistry'>
): boolean {
  const leases = host.getBrowserHostLeaseRegistry()
  const indexed = hasActivePairedPageHost(leases)
  if (indexed !== undefined) {
    return indexed
  }
  try {
    selectPairedPageHost(leases)
    return true
  } catch (error) {
    return isHostError(error, 'browser_host_ambiguous')
  }
}

/** A desktop that could host on request counts too, though it holds no lease yet. */
export function canPlacePairedPage(
  host: Pick<PairedPageHostSource, 'getBrowserHostLeaseRegistry' | 'getBrowserHostRequestRegistry'>
): boolean {
  return host.getBrowserHostRequestRegistry().hasVolunteer() || hasPairedPageHost(host)
}

/** No caller names a host for these pages, so the server picks one desktop and never leaves it ambiguous. */
export async function acquirePairedPageHost(
  host: PairedPageHostSource,
  workspaceId: string | undefined,
  askDesktop: boolean,
  signal?: AbortSignal
): Promise<BrowserHostLease> {
  signal?.throwIfAborted()
  const leases = host.getBrowserHostLeaseRegistry()
  // Only desktops that answer asks are asked; older ones keep the server's own browser.
  if (!askDesktop) {
    try {
      return selectPairedPageHost(leases)
    } catch (error) {
      // Several desktops already host: choose one of them rather than asking for another lease.
      if (error instanceof BrowserHostAmbiguousError) {
        return chooseAmongHosts(host, error.browserHostClientIds, workspaceId)
      }
      if (!isHostError(error, 'browser_host_unavailable')) {
        throw error
      }
    }
  }
  try {
    const requested = await untilAborted(
      host.getBrowserHostRequestRegistry().request(),
      signal,
      () => signal?.reason ?? new DOMException('The operation was aborted.', 'AbortError')
    )
    signal?.throwIfAborted()
    // Name the lease so another desktop attaching meanwhile cannot make selection ambiguous.
    const lease = selectPairedPageHost(
      leases,
      requested.browserHostClientId,
      requested.pairedDeviceId
    )
    if (lease.pairedDeviceId !== requested.pairedDeviceId) {
      throw new Error('browser_host_unavailable')
    }
    return lease
  } catch (error) {
    if (error instanceof BrowserHostUnresponsiveError) {
      const name = host.getPairedDeviceName?.(error.pairedDeviceId)
      throw new BrowserError('browser_host_unavailable', unresponsiveHostMessage(name))
    }
    // Other error codes already name their action.
    if (isHostError(error, 'browser_host_unavailable')) {
      throw new BrowserError('browser_host_unavailable', BROWSER_HOST_UNAVAILABLE_MESSAGE)
    }
    throw error
  }
}

// The desktop already showing this workspace's pages is where the user looks; the newest lease breaks ties.
function chooseAmongHosts(
  host: PairedPageHostSource,
  browserHostClientIds: readonly string[],
  workspaceId: string | undefined
): BrowserHostLease {
  const leases = host.getBrowserHostLeaseRegistry()
  const showingWorkspace = new Set(
    host
      .getRuntimeBrowserPageRegistry()
      .pagesOf()
      .filter((page) => page.workspaceId === workspaceId)
      .map((page) => page.placement.browserHostClientId)
  )
  const [chosen] = browserHostClientIds
    .map((browserHostClientId) => selectPairedPageHost(leases, browserHostClientId))
    .toSorted(
      (a, b) =>
        Number(showingWorkspace.has(b.browserHostClientId)) -
          Number(showingWorkspace.has(a.browserHostClientId)) ||
        b.browserHostGeneration - a.browserHostGeneration
    )
  if (!chosen) {
    throw new Error('browser_host_unavailable')
  }
  return chosen
}

function selectPairedPageHost(
  leases: BrowserHostLeaseRegistry,
  browserHostClientId?: string,
  ofDevice?: string
): BrowserHostLease {
  return leases.select(
    browserHostClientId,
    [BROWSER_HOST_WEBVIEW_CAPABILITY, BROWSER_CLIENT_AUTOMATION_HOST_CAPABILITY],
    ofDevice ? { ofDevice } : undefined
  )
}

function isHostError(error: unknown, code: string): boolean {
  return error instanceof Error && error.message === code
}
