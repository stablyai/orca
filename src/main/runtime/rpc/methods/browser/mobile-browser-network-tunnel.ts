import { isFetchBadPort } from '../../../../browser/browser-network-bad-ports'
import { parseBrowserNetworkExecutionHostKey } from '../../../../../shared/browser/client-hosting/browser-network-execution-host'
import type {
  BrowserNetworkExecutionRoute,
  BrowserNetworkExecutionRouteResolver
} from '../../../../browser/network/execution-routes/browser-network-execution-route-contract'
import { resolveBrowserNetworkExecutionRoute } from '../../../../browser/network/execution-routes/browser-network-execution-route-dispatch'
import { guardRemoteBrowserNetworkConnect } from '../../../../browser/network/execution-routes/browser-network-execution-route'
import { browserNetworkExecutionHostStorageIdentity } from '../../../../browser/routing/identity/browser-execution-host-storage-identity'
import { BrowserNetworkTunnelOutboundMemoryBudgetRegistry } from '../../../../browser/network/tunnels/browser-network-tunnel-outbound-memory-budget'
import { BrowserNetworkTunnelSession } from '../../../../browser/network/tunnels/browser-network-tunnel-session'
import { randomUUID } from 'node:crypto'
import {
  MOBILE_BROWSER_TUNNEL_METHOD,
  MOBILE_BROWSER_TUNNEL_UNSUBSCRIBE_METHOD,
  MobileBrowserTunnelParams,
  MobileBrowserTunnelUnsubscribeParams
} from '../../../../../shared/browser/network/tunnels/mobile-browser-tunnel-protocol'
import { defineMethod, defineStreamingMethod } from '../../core'

// The phone already keeps each paired host apart, so the host part of a WSL identity can be a constant.
const PHONE_STORAGE_AUTHORITY = 'phone-paired-host'
// Phones have their own budget, so they can never use up what the desktop's tunnels need.
const PHONE_TUNNEL_OUTBOUND_MEMORY = new BrowserNetworkTunnelOutboundMemoryBudgetRegistry({
  processMaxBytes: 64 * 1024 * 1024
})
const MAX_TUNNEL_GENERATION = 0xffff_ffff
let lastTunnelGeneration = 0

function nextTunnelGeneration(): number {
  lastTunnelGeneration =
    lastTunnelGeneration >= MAX_TUNNEL_GENERATION ? 1 : lastTunnelGeneration + 1
  return lastTunnelGeneration
}

/** A phone's own web view reaches the workspace's network through this tunnel, so pages see this host's address and sign-ins.
 *  Workspace permission already runs host-user commands, so the tunnel grants nothing a terminal could not; it keeps browser port rules. */
export function createMobileBrowserTunnelMethods(
  memoryBudgets: BrowserNetworkTunnelOutboundMemoryBudgetRegistry = PHONE_TUNNEL_OUTBOUND_MEMORY,
  resolveExecutionRoute: BrowserNetworkExecutionRouteResolver = resolveBrowserNetworkExecutionRoute
) {
  return [
    defineStreamingMethod({
      name: MOBILE_BROWSER_TUNNEL_METHOD,
      permission: 'workspace',
      share: 'not-shared',
      // Tunnel frames arrive on this computer's socket, so a relayed server could never receive them.
      callers: { phone: 'paired-desktop', teammate: 'refused' },
      params: MobileBrowserTunnelParams,
      handler: async (
        params,
        {
          runtime,
          connectionId,
          pairedDeviceId,
          clientKind,
          sendBinary,
          registerBrowserTunnelFrameHandler,
          signal
        },
        emit
      ) => {
        if (
          clientKind !== 'mobile' ||
          !connectionId ||
          !pairedDeviceId ||
          !sendBinary ||
          !registerBrowserTunnelFrameHandler
        ) {
          throw new Error('authenticated_phone_browser_tunnel_required')
        }
        const resolution = await runtime.parts.browser.browserRpcRouting.executionHostKeyOf(
          params.workspaceId
        )
        if (resolution.status !== 'resolved') {
          throw new Error('browser_tunnel_execution_host_unavailable')
        }
        if (signal?.aborted) {
          return
        }
        const outboundMemory = memoryBudgets.acquire(`mobile:${pairedDeviceId}`)
        if (!outboundMemory) {
          throw new Error('browser_tunnel_memory_admission_failed')
        }
        const executionHost = parseBrowserNetworkExecutionHostKey(resolution.executionHostKey)
        let route: BrowserNetworkExecutionRoute
        try {
          route = await resolveExecutionRoute({
            executionHost,
            runtimeId: runtime.getRuntimeId(),
            runtimeRevision: runtime.getStartedAt(),
            ...(signal ? { signal } : {})
          })
        } catch (error) {
          outboundMemory.release()
          throw new Error('browser_tunnel_execution_host_unavailable', { cause: error })
        }

        const tunnelGeneration = nextTunnelGeneration()
        // Unguessable, because the unsubscribe method trusts whoever names it.
        const subscriptionId = `mobile-browser-tunnel:${randomUUID()}`
        let resolveClosed = (): void => {}
        const closed = new Promise<void>((resolve) => {
          resolveClosed = resolve
        })
        // SSH and WSL routes dial from another machine, so they get the same metadata guard as the desktop tunnel.
        const connectRoute =
          executionHost.kind === 'native'
            ? route.connect
            : guardRemoteBrowserNetworkConnect(route.connect)
        const session = new BrowserNetworkTunnelSession({
          tunnelGeneration,
          connect: (target) => {
            if (isFetchBadPort(target.port)) {
              throw new Error('browser_tunnel_port_blocked')
            }
            return connectRoute(target)
          },
          sendBinary: (bytes) => sendBinary(bytes) !== false,
          claimAggregateRetainedBytes: outboundMemory.claimApplicationBytes,
          onClose: () => {
            try {
              emit({ type: 'closed', tunnelGeneration })
            } finally {
              resolveClosed()
            }
          }
        })
        let unregisterFrames = (): void => {}
        let cleaned = false
        const cleanup = (): void => {
          if (cleaned) {
            return
          }
          cleaned = true
          try {
            unregisterFrames()
            session.close()
          } finally {
            outboundMemory.release()
            resolveClosed()
            void Promise.resolve(route.close()).catch(() => {})
          }
        }
        try {
          unregisterFrames = registerBrowserTunnelFrameHandler((bytes) =>
            session.handleBinary(bytes)
          )
          runtime.registerSubscriptionCleanup(subscriptionId, cleanup, connectionId)
          signal?.addEventListener('abort', cleanup, { once: true })
          void route.whenInvalidated?.then(cleanup)
          if (signal?.aborted || !route.isValid()) {
            return
          }
          emit({
            type: 'ready',
            tunnelGeneration,
            subscriptionId,
            ...(executionHost.kind === 'native'
              ? {}
              : {
                  networkKey: browserNetworkExecutionHostStorageIdentity(
                    executionHost,
                    PHONE_STORAGE_AUTHORITY
                  )
                })
          })
          await closed
        } finally {
          signal?.removeEventListener('abort', cleanup)
          try {
            // Drops the registry entry too; a tunnel that ended on its own would otherwise keep it until the socket closes.
            runtime.cleanupSubscription(subscriptionId)
          } finally {
            cleanup()
          }
        }
      }
    }),
    defineMethod({
      name: MOBILE_BROWSER_TUNNEL_UNSUBSCRIBE_METHOD,
      permission: 'workspace',
      share: 'not-shared',
      callers: { phone: 'paired-desktop', teammate: 'refused' },
      params: MobileBrowserTunnelUnsubscribeParams,
      handler: (params, { runtime }) => {
        runtime.cleanupSubscription(params.subscriptionId)
        return { unsubscribed: true }
      }
    })
  ]
}

export const MOBILE_BROWSER_TUNNEL_METHODS = createMobileBrowserTunnelMethods()
