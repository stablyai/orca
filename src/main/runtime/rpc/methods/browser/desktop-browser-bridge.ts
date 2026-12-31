import {
  DESKTOP_BROWSER_BRIDGE_CANCEL_CAPABILITY,
  DESKTOP_BROWSER_BRIDGE_EXPECT_URL_CAPABILITY,
  DESKTOP_BROWSER_BRIDGE_INSTANCE_ID_CAPABILITY,
  DESKTOP_BROWSER_BRIDGE_RUNTIME_CAPABILITY,
  DESKTOP_BROWSER_BRIDGE_SET_UNROUTED_STATUS_METHOD,
  DesktopBrowserBridgeAttachParams,
  DesktopBrowserBridgeResultChunkParams,
  DesktopBrowserBridgeResultParams,
  DesktopBrowserBridgeSetUnroutedStatusParams
} from '#shared/browser/client-hosting/desktop-browser-bridge-protocol'
import {
  DESKTOP_BROWSER_BRIDGE_DOWNLOAD_ABORT_METHOD,
  DESKTOP_BROWSER_BRIDGE_DOWNLOAD_WRITE_METHOD,
  DESKTOP_BROWSER_BRIDGE_FILE_READ_METHOD,
  DesktopBrowserBridgeDownloadAbortParams,
  DesktopBrowserBridgeDownloadWriteParams,
  DesktopBrowserBridgeFileReadParams
} from '#shared/browser/client-hosting/desktop-browser-bridge-file-transfer-protocol'
import { desktopBrowserBridgePeerKey } from '../../../desktop-browser-bridge/desktop-browser-bridge-host-state'
import {
  getDesktopBrowserBridgeRegistry,
  isDesktopBrowserBridgeHostEnabled
} from '../../../desktop-browser-bridge/desktop-browser-bridge-registry'
import { defineMethod, defineStreamingMethod, type RpcContext } from '../../core'

function requireAuthenticatedBridgePeer(context: RpcContext): {
  connectionId: string
  pairedDeviceId: string
} {
  if (!isDesktopBrowserBridgeHostEnabled()) {
    throw new Error('desktop_browser_bridge_not_served')
  }
  const { clientKind, connectionId, pairedDeviceId } = context
  // Host commands and unrouted status require an authenticated, E2EE paired-desktop socket.
  if (clientKind !== 'runtime' || !connectionId || !pairedDeviceId) {
    throw new Error('authenticated_desktop_browser_bridge_required')
  }
  return { connectionId, pairedDeviceId }
}

function requireBridgeCaller(context: RpcContext): {
  connectionId: string
  pairedDeviceId: string
} {
  const peer = requireAuthenticatedBridgePeer(context)
  if (!context.clientCapabilities?.includes(DESKTOP_BROWSER_BRIDGE_RUNTIME_CAPABILITY)) {
    throw new Error('desktop_browser_bridge_capability_required')
  }
  return peer
}

export const DESKTOP_BROWSER_BRIDGE_RPC_METHODS = [
  defineStreamingMethod({
    name: 'desktopBrowserBridge.attach',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: DesktopBrowserBridgeAttachParams,
    handler: async (params, context, emit) => {
      const caller = requireBridgeCaller(context)
      const { runtime, signal } = context
      const acceptsCancel =
        context.clientCapabilities?.includes(DESKTOP_BROWSER_BRIDGE_CANCEL_CAPABILITY) ?? false
      const hasInstanceIdCapability =
        context.clientCapabilities?.includes(DESKTOP_BROWSER_BRIDGE_INSTANCE_ID_CAPABILITY) === true
      const peerKey = desktopBrowserBridgePeerKey(caller.pairedDeviceId, params.bridgeClientId)
      const handle = getDesktopBrowserBridgeRegistry(runtime).attach({
        ...caller,
        peerKeyMatchesInstanceId: hasInstanceIdCapability,
        resolvePeer: () => {
          const declared = context.deviceSelf?.clientInstanceId()
          return {
            peerKey,
            ...(declared
              ? { declaredPeerKey: desktopBrowserBridgePeerKey(caller.pairedDeviceId, declared) }
              : {}),
            matchesInstanceId: hasInstanceIdCapability
          }
        },
        acceptsCancel,
        enforcesExpectUrl:
          context.clientCapabilities?.includes(DESKTOP_BROWSER_BRIDGE_EXPECT_URL_CAPABILITY) ??
          false,
        capabilities: context.clientCapabilities ?? [],
        emit
      })
      let release = (): void => {}
      const released = new Promise<void>((resolve) => {
        release = resolve
      })
      let cleaned = false
      const cleanup = (): void => {
        if (cleaned) {
          return
        }
        cleaned = true
        handle.detach()
        release()
      }
      try {
        runtime.parts.events.subscriptions.register(
          `desktop-browser-bridge:${params.bridgeClientId}:${handle.attachmentId}`,
          cleanup,
          caller.connectionId
        )
        signal?.addEventListener('abort', cleanup, { once: true })
        if (signal?.aborted) {
          return
        }
        emit({ type: 'ready', attachmentId: handle.attachmentId })
        await released
      } finally {
        signal?.removeEventListener('abort', cleanup)
        cleanup()
      }
    }
  }),
  defineMethod({
    name: DESKTOP_BROWSER_BRIDGE_SET_UNROUTED_STATUS_METHOD,
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: DesktopBrowserBridgeSetUnroutedStatusParams,
    handler: (params, context) => {
      const caller = requireAuthenticatedBridgePeer(context)
      const registry = getDesktopBrowserBridgeRegistry(context.runtime)
      const cleanupId = `desktop-browser-bridge-unrouted:${caller.connectionId}`
      if (params.reason === null || context.signal?.aborted) {
        context.runtime.parts.events.subscriptions.cleanup(cleanupId)
        registry.setUnroutedReason(caller.connectionId, null)
        return { recorded: false }
      }
      // Register cleanup before setting so replacing an older registration cannot wipe the new reason.
      context.runtime.parts.events.subscriptions.register(
        cleanupId,
        () => registry.setUnroutedReason(caller.connectionId, null),
        caller.connectionId
      )
      registry.setUnroutedReason(caller.connectionId, params.reason, () =>
        desktopBrowserBridgePeerKey(caller.pairedDeviceId, context.deviceSelf?.clientInstanceId())
      )
      return { recorded: true }
    }
  }),
  defineMethod({
    name: 'desktopBrowserBridge.resultChunk',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: DesktopBrowserBridgeResultChunkParams,
    handler: (params, context) => {
      const caller = requireBridgeCaller(context)
      return {
        accepted: getDesktopBrowserBridgeRegistry(context.runtime).appendResultChunk(caller, params)
      }
    }
  }),
  defineMethod({
    name: 'desktopBrowserBridge.result',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: DesktopBrowserBridgeResultParams,
    handler: (params, context) => {
      const caller = requireBridgeCaller(context)
      return { accepted: getDesktopBrowserBridgeRegistry(context.runtime).settle(caller, params) }
    }
  }),
  defineMethod({
    name: DESKTOP_BROWSER_BRIDGE_FILE_READ_METHOD,
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: DesktopBrowserBridgeFileReadParams,
    handler: (params, context) =>
      getDesktopBrowserBridgeRegistry(context.runtime).readHostFile(
        requireBridgeCaller(context),
        params
      )
  }),
  defineMethod({
    name: DESKTOP_BROWSER_BRIDGE_DOWNLOAD_WRITE_METHOD,
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: DesktopBrowserBridgeDownloadWriteParams,
    handler: async (params, context) => ({
      accepted: true as const,
      ...(await getDesktopBrowserBridgeRegistry(context.runtime).writeDownload(
        requireBridgeCaller(context),
        params
      ))
    })
  }),
  defineMethod({
    name: DESKTOP_BROWSER_BRIDGE_DOWNLOAD_ABORT_METHOD,
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: DesktopBrowserBridgeDownloadAbortParams,
    handler: (params, context) => ({
      released: getDesktopBrowserBridgeRegistry(context.runtime).abortDownload(
        requireBridgeCaller(context),
        params
      )
    })
  })
]
