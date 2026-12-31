import { requireCommandResultIdentity } from './browser-client-host-command-result-identity'
import { BROWSER_PAGE_INITIALIZATION_ACTION_METHODS } from './browser-page-initialization-action'
import {
  BROWSER_CLIENT_HOST_RUNTIME_CAPABILITY,
  BROWSER_CLIENT_PAGE_METADATA_RUNTIME_CAPABILITY
} from '#shared/browser/runtime/browser-runtime-capabilities'
import { BrowserClientPageMetadataParams } from '#shared/browser/client-hosting/browser-client-page-metadata-protocol'
import {
  BROWSER_CLIENT_HOST_REQUEST_CAPABILITY,
  BrowserClientHostRequestResultParams
} from '#shared/browser/client-hosting/browser-client-host-request-protocol'
import {
  BROWSER_CLIENT_HOST_AUTHORITY_MISMATCH_CODE,
  BROWSER_CLIENT_PAGE_INITIALIZATION_CAPABILITY,
  BrowserClientHostAttachParams,
  BrowserClientHostCommandResultChunkParams,
  BrowserClientHostCommandResultParams
} from '#shared/browser/client-hosting/browser-client-host-protocol'
import { BROWSER_CLIENT_HOST_COMMAND_RESULT_CHUNK_METHOD } from '#shared/browser/client-hosting/browser-client-automation-protocol'
import { BrowserError } from '../../../../browser/browser-error'
import { getRuntimeBrowserPageRegistry } from '../../../browser/client-pages/runtime-browser-page-registry'
import { adoptRuntimeBrowserClientPagesFromInventory } from '../../../browser/client-pages/runtime-browser-client-page-adoption'
import { recoverUnavailableRuntimeBrowserClientPages } from '../../../browser/client-pages/runtime-browser-client-page-recovery'
import { releaseRuntimeBrowserClientPageRecord } from '../../../browser/client-pages/runtime-browser-client-page-release'
import { getBrowserHostRequestRegistry } from '../../../browser-host/leases/browser-host-request-registry'
import { defineMethod, defineStreamingMethod } from '../../core'

export const BROWSER_CLIENT_HOST_METHODS = [
  ...BROWSER_PAGE_INITIALIZATION_ACTION_METHODS,
  defineStreamingMethod({
    name: 'browser.clientHost.attach',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'own', hostWindow: 'none' } },
    params: BrowserClientHostAttachParams,
    handler: async (
      params,
      {
        runtime,
        connectionId,
        pairedDeviceId,
        clientKind,
        clientCapabilities,
        callerScope,
        signal
      },
      emit
    ) => {
      if (clientKind !== 'runtime' || !connectionId || !pairedDeviceId) {
        throw new Error('authenticated_browser_client_host_required')
      }
      if (!clientCapabilities?.includes(BROWSER_CLIENT_HOST_RUNTIME_CAPABILITY)) {
        throw new Error('browser_client_host_capability_required')
      }
      if (params.authorityRuntimeId !== runtime.parts.host.getRuntimeId()) {
        throw new BrowserError(
          BROWSER_CLIENT_HOST_AUTHORITY_MISMATCH_CODE,
          BROWSER_CLIENT_HOST_AUTHORITY_MISMATCH_CODE
        )
      }

      const registry = runtime.parts.browser.hostLeases
      const pages = getRuntimeBrowserPageRegistry(runtime)
      // Attach inventory cannot describe pages created or replaced after readiness is published.
      const pagePlacementsAtAttach = new Map(
        pages.everyPage().map((page) => [page.browserPageId, page.placement])
      )
      const handle = registry.attach(
        {
          browserHostClientId: params.browserHostClientId,
          connectionId,
          pairedDeviceId,
          hostCapabilities: params.hostCapabilities,
          pageCommandProtocolVersion: params.pageCommandProtocolVersion,
          pageInventoryProtocolVersion: params.pageInventoryProtocolVersion,
          pageInventory: params.pageInventory,
          pageReconciliationProtocolVersion: params.pageReconciliationProtocolVersion,
          leaseReconnectProtocolVersion: params.leaseReconnectProtocolVersion,
          fileChannelProtocolVersion: params.fileChannelProtocolVersion,
          teammate: callerScope?.kind === 'bot-share'
        },
        () => runtime.parts.tabs.hostedPageLists.pagesReconciled(pairedDeviceId)
      )
      let releaseCommandDelivery = (): void => {}
      let resolveDisconnected = (): void => {}
      const whenDisconnected = new Promise<void>((resolve) => {
        resolveDisconnected = resolve
      })
      let cleaned = false
      const cleanup = (): void => {
        if (cleaned) {
          return
        }
        cleaned = true
        releaseCommandDelivery()
        handle.disconnect()
        resolveDisconnected()
      }
      const subscriptionId = JSON.stringify([
        'browser-client-host',
        connectionId,
        params.browserHostClientId
      ])
      const initializationLifetime = new AbortController()
      const initializationSignal = signal
        ? AbortSignal.any([signal, initializationLifetime.signal])
        : initializationLifetime.signal
      try {
        runtime.parts.events.subscriptions.register(subscriptionId, cleanup, connectionId)
        signal?.addEventListener('abort', cleanup, { once: true })
        if (signal?.aborted) {
          cleanup()
          return
        }
        emit({
          type: 'ready',
          authorityEpoch: handle.lease.authorityEpoch,
          browserHostGeneration: handle.lease.browserHostGeneration,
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
          ...(handle.lease.fileChannelProtocolVersion
            ? { fileChannelProtocolVersion: handle.lease.fileChannelProtocolVersion }
            : {})
        })
        const ledger = params.pageCommandProtocolVersion
          ? registry.requireCommandResultLedger(handle.lease)
          : undefined
        if (ledger) {
          releaseCommandDelivery = registry.attachCommandDelivery(
            {
              authorityEpoch: handle.lease.authorityEpoch,
              browserHostClientId: handle.lease.browserHostClientId,
              browserHostGeneration: handle.lease.browserHostGeneration,
              pairedDeviceId
            },
            emit
          )
        }
        const isClosing = (id: string, generation: number) =>
          ledger?.hasOutstandingPageClose(id, generation) ?? false
        // Adopt surviving client guests before recovery, which only reconciles records the runtime already knows.
        const adoption = await adoptRuntimeBrowserClientPagesFromInventory({
          isClosing,
          lease: handle.lease,
          authority: registry,
          pages,
          notifyPageList: (page) => runtime.parts.browser.notifyBrowserPageList(page),
          resolveExecutionHostKey: (workspaceId) =>
            runtime.parts.browser.browserRpcRouting.executionHostKeyOf(workspaceId),
          signal: initializationSignal
        })
        const modern = handle.lease.hostCapabilities?.includes(
          BROWSER_CLIENT_PAGE_INITIALIZATION_CAPABILITY
        )
        if (!modern) {
          registry.sealClientPageInitializations(
            handle.lease,
            adoption.unadoptedPageIds.length !== 0
          )
        }
        await recoverUnavailableRuntimeBrowserClientPages({
          lease: handle.lease,
          authority: registry,
          pages,
          pagePlacementsAtAttach,
          isClosing,
          notifyPageList: (page) => runtime.parts.browser.notifyBrowserPageList(page),
          releaseUnrecoverablePage: (page) =>
            releaseRuntimeBrowserClientPageRecord(
              pages,
              page.browserPageId,
              page.placement,
              (...row) => runtime.parts.browser.retireRuntimeOwnedBrowserSessionTab(...row)
            ),
          resolveExecutionHostKey: (workspaceId) =>
            runtime.parts.browser.browserRpcRouting.executionHostKeyOf(workspaceId),
          adoptedPageIds: new Set(adoption.adoptedPageIds),
          claimedPageIds: new Set(adoption.claimedPageIds),
          signal: initializationSignal
        })
        if (modern) {
          const claimed = new Set(adoption.claimedPageIds)
          registry.sealClientPageInitializations(
            handle.lease,
            adoption.unadoptedPageIds.some((id) => !claimed.has(id))
          )
        }
        const reason = await Promise.race([
          handle.whenFenced,
          whenDisconnected.then(() => undefined),
          handle.whenConnectionSuperseded.then(() => undefined)
        ])
        if (!reason) {
          return
        }
        emit({
          type: 'revoked',
          authorityEpoch: handle.lease.authorityEpoch,
          browserHostGeneration: handle.lease.browserHostGeneration,
          reason: reason === 'replaced' ? 'replaced' : 'released'
        })
      } finally {
        initializationLifetime.abort()
        signal?.removeEventListener('abort', cleanup)
        cleanup()
      }
    }
  }),
  defineMethod({
    name: 'browser.clientHost.commandResult',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'own', hostWindow: 'none' } },
    params: BrowserClientHostCommandResultParams,
    handler: (params, context) => {
      const accepted = context.runtime.parts.browser.hostLeases.settleClientPageCommand(
        requireCommandResultIdentity(params, context),
        params
      )
      return { accepted }
    }
  }),
  defineMethod({
    name: BROWSER_CLIENT_HOST_COMMAND_RESULT_CHUNK_METHOD,
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'own', hostWindow: 'none' } },
    params: BrowserClientHostCommandResultChunkParams,
    handler: (params, context) => {
      context.runtime.parts.browser.hostLeases
        .requireCommandResultLedger(requireCommandResultIdentity(params, context))
        .stageResultChunk(params)
      return { accepted: true }
    }
  }),
  defineMethod({
    name: 'browser.clientHost.requestResult',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'own', hostWindow: 'none' } },
    params: BrowserClientHostRequestResultParams,
    handler: (params, { runtime, pairedDeviceId, clientKind, clientCapabilities }) => {
      if (clientKind !== 'runtime' || !pairedDeviceId) {
        throw new Error('authenticated_browser_client_host_required')
      }
      if (!clientCapabilities?.includes(BROWSER_CLIENT_HOST_REQUEST_CAPABILITY)) {
        throw new Error('browser_client_host_request_capability_required')
      }
      return {
        accepted: getBrowserHostRequestRegistry(runtime).settle({ pairedDeviceId }, params)
      }
    }
  }),
  defineMethod({
    name: 'browser.clientHost.pageMetadata',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'own', hostWindow: 'none' } },
    params: BrowserClientPageMetadataParams,
    handler: (
      params,
      { runtime, pairedDeviceId, connectionId, clientKind, clientCapabilities }
    ) => {
      if (clientKind !== 'runtime' || !pairedDeviceId || !connectionId) {
        throw new Error('authenticated_browser_client_host_required')
      }
      if (
        !clientCapabilities?.includes(BROWSER_CLIENT_HOST_RUNTIME_CAPABILITY) ||
        !clientCapabilities.includes(BROWSER_CLIENT_PAGE_METADATA_RUNTIME_CAPABILITY)
      ) {
        throw new Error('browser_client_page_metadata_capability_required')
      }
      const placement = {
        kind: 'client' as const,
        browserHostClientId: params.browserHostClientId,
        browserHostGeneration: params.browserHostGeneration,
        pageHostGeneration: params.pageHostGeneration
      }
      runtime.parts.browser.hostLeases.requireClientPageConnection({
        browserPageId: params.browserPageId,
        placement,
        pairedDeviceId,
        connectionId
      })
      const pages = getRuntimeBrowserPageRegistry(runtime)
      const page = pages.getPage(params.browserPageId)
      if (!page) {
        throw new Error('browser_runtime_page_required')
      }
      const accepted = pages.updatePageMetadata(params.browserPageId, placement, params)
      if (accepted) {
        runtime.parts.browser.notifyBrowserPageList(page, 'metadata')
      }
      return { accepted }
    }
  })
]
