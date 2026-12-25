import { webContents } from 'electron'
import {
  BrowserClientPageMetadataAck,
  type BrowserClientPageMetadataParams
} from '../../../../shared/browser/client-hosting/browser-client-page-metadata-protocol'
import { RemoteRuntimeClientError } from '../../../../shared/remote-runtime/remote-runtime-client-error'
import type { RuntimeRpcResponse } from '../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import {
  hasBrowserPageRemoteViewers,
  onBrowserPageRemoteViewersChanged
} from '../../guest-lifecycle/browser-page-remote-viewers'
import {
  onBrowserGuestSemanticVisibilityChanged,
  readBrowserGuestSemanticVisibility
} from '../../guest-lifecycle/manager/registration/browser-guest-idle-protection'
import { browserManager } from '../../guest-lifecycle/manager/browser-manager'
import {
  observeBrowserGuestMetadata,
  peekBrowserGuestMetadata
} from '../../guest-lifecycle/navigation/browser-guest-metadata'
import type { BrowserRoutePageGuestIdentity } from '../../routing/guest-authority/browser-route-page-authority'
import type {
  BrowserClientPageGuestDetails,
  BrowserClientPageMetadataSource
} from '../lifecycle/browser-client-page-metadata-publisher'

type BrowserClientPageMetadataSender = {
  sendPageMetadataRequest(
    params: unknown,
    timeoutMs: number,
    idlePassive: boolean
  ): Promise<RuntimeRpcResponse<unknown>>
}

// Match longer lease request budgets: an early metadata timeout would tear down the shared lease.
const BROWSER_CLIENT_PAGE_METADATA_REQUEST_TIMEOUT_MS = 30_000

/** Page metadata must use the lease’s own connection ID to pass runtime admission. */
export class BrowserClientPageMetadataLeaseSource implements BrowserClientPageMetadataSource {
  private sender: BrowserClientPageMetadataSender | null = null

  /** Authority replacement binds the new lease's host here. */
  bind(sender: BrowserClientPageMetadataSender): void {
    this.sender = sender
  }

  observe(listener: (browserPageId: string) => void): () => void {
    const stops = [
      observeBrowserGuestMetadata(listener),
      onBrowserPageRemoteViewersChanged(listener),
      onBrowserGuestSemanticVisibilityChanged((guest) => {
        const browserPageId = peekBrowserGuestMetadata(guest)?.browserPageId
        if (browserPageId) {
          listener(browserPageId)
        }
      })
    ]
    return () => stops.forEach((stop) => stop())
  }

  read({
    browserPageId,
    webContentsId
  }: BrowserRoutePageGuestIdentity): BrowserClientPageGuestDetails | null {
    const guest = webContents.fromId(webContentsId)
    const details = guest && !guest.isDestroyed() ? peekBrowserGuestMetadata(guest) : null
    if (!guest || details?.browserPageId !== browserPageId) {
      return null
    }
    return {
      ...details,
      icon: browserManager.readGuestTabFavicon(webContentsId),
      openingUrl: browserManager.getInFlightNavigationUrl(guest),
      watched:
        hasBrowserPageRemoteViewers(browserPageId) ||
        readBrowserGuestSemanticVisibility(guest) === true
    }
  }

  async publish(
    params: BrowserClientPageMetadataParams,
    idlePassive: boolean
  ): Promise<{ accepted: boolean }> {
    if (!this.sender) {
      throw new RemoteRuntimeClientError(
        'remote_runtime_unavailable',
        'Remote runtime browser host lease is unavailable.'
      )
    }
    const response = await this.sender.sendPageMetadataRequest(
      params,
      BROWSER_CLIENT_PAGE_METADATA_REQUEST_TIMEOUT_MS,
      idlePassive
    )
    if (!response.ok) {
      throw new RemoteRuntimeClientError(response.error.code, response.error.message)
    }
    const ack = BrowserClientPageMetadataAck.safeParse(response.result)
    if (!ack.success) {
      throw new Error('browser_client_page_metadata_ack_invalid')
    }
    return ack.data
  }
}
