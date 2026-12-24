import {
  BROWSER_CLIENT_HOST_RUNTIME_CAPABILITY,
  BROWSER_CLIENT_POPUP_STATE_RUNTIME_CAPABILITY
} from '../../../../../shared/browser/runtime/browser-runtime-capabilities'
import {
  BROWSER_CLIENT_POPUP_STATE_METHOD,
  BrowserClientPopupStateParams
} from '../../../../../shared/browser/client-hosting/browser-client-popup-protocol'
import { getBrowserHostLeaseRegistry } from '../../../browser-host/leases/browser-host-lease-registry-instance'
import { getRuntimeBrowserPageRegistry } from '../../../browser/client-pages/runtime-browser-page-registry'
import { defineMethod } from '../../core'

export function buildBrowserClientHostReadyEvent(
  lease: {
    authorityEpoch: string
    browserHostGeneration: number
    fileChannelProtocolVersion?: 1
  },
  params: {
    pageCommandProtocolVersion?: 1
    pageInventoryProtocolVersion?: 1
    leaseReconnectProtocolVersion?: 1
    pageReconciliationProtocolVersion?: 1
  },
  popupPagesSupported: boolean
) {
  return {
    type: 'ready' as const,
    authorityEpoch: lease.authorityEpoch,
    browserHostGeneration: lease.browserHostGeneration,
    ...(params.pageCommandProtocolVersion
      ? { pageCommandProtocolVersion: params.pageCommandProtocolVersion }
      : {}),
    ...(params.pageInventoryProtocolVersion
      ? { pageInventoryProtocolVersion: params.pageInventoryProtocolVersion }
      : {}),
    ...(params.leaseReconnectProtocolVersion
      ? { leaseReconnectProtocolVersion: params.leaseReconnectProtocolVersion }
      : {}),
    ...(params.pageReconciliationProtocolVersion
      ? { pageReconciliationProtocolVersion: params.pageReconciliationProtocolVersion }
      : {}),
    ...(lease.fileChannelProtocolVersion
      ? { fileChannelProtocolVersion: lease.fileChannelProtocolVersion }
      : {}),
    ...(popupPagesSupported ? { popupStateProtocolVersion: 1 as const } : {})
  }
}

export const BROWSER_CLIENT_HOST_POPUP_STATE_METHOD = defineMethod({
  name: BROWSER_CLIENT_POPUP_STATE_METHOD,
  permission: 'workspace',
  share: 'not-shared',
  params: BrowserClientPopupStateParams,
  handler: (params, { runtime, pairedDeviceId, connectionId, clientKind, clientCapabilities }) => {
    if (clientKind !== 'runtime' || !pairedDeviceId || !connectionId) {
      throw new Error('authenticated_browser_client_host_required')
    }
    if (
      !clientCapabilities?.includes(BROWSER_CLIENT_HOST_RUNTIME_CAPABILITY) ||
      !clientCapabilities.includes(BROWSER_CLIENT_POPUP_STATE_RUNTIME_CAPABILITY)
    ) {
      throw new Error('browser_client_popup_state_capability_required')
    }
    const openerPlacement = {
      kind: 'client' as const,
      browserHostClientId: params.browserHostClientId,
      browserHostGeneration: params.browserHostGeneration,
      pageHostGeneration: params.openerPageHostGeneration
    }
    getBrowserHostLeaseRegistry(runtime).requireClientPageConnection({
      browserPageId: params.openerBrowserPageId,
      placement: openerPlacement,
      pairedDeviceId,
      connectionId
    })
    const pages = getRuntimeBrowserPageRegistry(runtime)
    if (!pages.getPage(params.openerBrowserPageId)) {
      throw new Error('browser_runtime_page_required')
    }
    const accepted =
      params.state === 'open'
        ? pages.popups.upsert(params.openerBrowserPageId, openerPlacement, {
            browserPageId: params.browserPageId,
            url: params.url,
            title: params.title,
            loading: params.loading,
            revision: params.revision
          })
        : pages.popups.close(
            params.browserPageId,
            params.openerBrowserPageId,
            openerPlacement,
            params.revision
          )
    return { accepted }
  }
})
