import { createHostedBridge } from './backend-hosted-bridge'
import { peekBrowserClientHostId } from '../browser/client-hosts/lifecycle/browser-client-host-id'
import { createRemoteBrowserHttpsProxy } from '../browser/network/tunnels/remote-browser-https-proxy'
import {
  LocalSshBrowserRoute,
  localSshBrowserRouteDependencies
} from '../browser/routing/local-host-partitions/local-ssh-browser-route'
import { awaitSshStartupReady } from '../ssh/application/ssh-startup-ready'
import { getSshTargetRegistryStore } from '../ssh/targets/ssh-target-registry'
import {
  HOSTED_BROWSER_EVENT,
  type HostedBridgeQuery,
  type HostedCall,
  type HostedChange,
  type HostedPage,
  type HostedEvent,
  type HostedServer
} from '#shared/backend/backend-hosted-browser'
import type { BackendPortRpc } from '#shared/backend/backend-port-rpc'
import { resolveEnvironment } from '#shared/remote-runtime/host-store/runtime-environment-store'
import { getPreferredPairedRuntimeConnection } from '#shared/remote-runtime/host-catalog/runtime-environments'
import type {
  RemoteRuntimeTransportSubscription,
  RemoteRuntimeTransportSubscriptionCallbacks
} from '#shared/remote-runtime/requests/remote-runtime-subscription-contract'
import { RemoteRuntimeClientError } from '#shared/remote-runtime/remote-runtime-client-error'
import { PairedRuntimeBrowserNetworkRoute } from '../browser/network/execution-routes/paired-runtime-browser-network-route'
import { browserHostIdleStopRefusal } from '../browser/client-hosts/leases/browser-host-lease-idle-stop'
import { subscribePreparedRemoteRuntimeTransport } from '../runtime/environments/shared-host-folder-scope'
import { isRuntimeEnvironmentManuallyDisconnected } from '../runtime/environments/connectivity/runtime-environment-manual-disconnect'
import { getRuntimeEnvironmentCapabilityIncarnation } from '../runtime/environments/connections/runtime-environment-capability-evidence'
import { onRuntimeEnvironmentRemoved } from '../runtime/environments/catalog/runtime-environment-removal-hooks'
import { onRuntimeEnvironmentTransportGenerationRetired } from '../runtime/environments/connections/runtime-environment-transport-generation'
import { getRuntimeEnvironmentStatusSnapshot } from '../runtime/environments/connections/runtime-environment-request-connections'
import { getRuntimeEnvironmentStatus } from '../runtime/environments/status/runtime-environment-status-probe'
import { answersTeammateViewHere } from '../runtime/environments/teammate-view/teammate-view-channel'
import {
  isTeammateViewOwner,
  teammateViewKeyOf
} from '#shared/workspace/identity/teammate-view-owner-name'
import {
  bindPairedTeammateView,
  pairedTeammateViewHost
} from '#shared/remote-runtime/pairing/paired-teammate-views'
import {
  SHARED_HOST_PAIRING_REVISION,
  sharedHostsReady,
  sharedHostKey,
  keptSharedHostEnvironmentIds
} from '#shared/remote-runtime/pairing/shared-host-keys'
import {
  areActiveTeamCapabilitiesKnown,
  isActiveTeamSessionUnreadable
} from '../orca-profiles/cloud-auth/active-team-capabilities'
import { teamSharingOn } from '../bots/team-share/team-sharing-switch'
import {
  linkTeammateView,
  VIEW_PAIRING_REVISION
} from '../runtime/environments/teammate-view/teammate-view-browser-host'
import type { PlacementHost } from '../runtime/environments/browser-hosting/prepare-browser-placement'

function sessionLoading() {
  return !areActiveTeamCapabilitiesKnown() || isActiveTeamSessionUnreadable()
}

async function restoringHost({ environmentId, pairingRevision }: HostedServer) {
  if (pairingRevision === SHARED_HOST_PAIRING_REVISION) {
    await sharedHostsReady()
    if (sharedHostKey(environmentId)) {
      return false
    }
    const kept = await keptSharedHostEnvironmentIds()
    return (
      !kept || (sessionLoading() && (kept.has(environmentId) || isTeammateViewOwner(environmentId)))
    )
  }
  if (!isTeammateViewOwner(environmentId)) {
    return false
  }
  if (pairingRevision === VIEW_PAIRING_REVISION) {
    return sessionLoading()
  }
  // The window rebinds each paired view separately after the backend announces readiness.
  return !pairedTeammateViewHost(environmentId) && (sessionLoading() || teamSharingOn())
}

type Handle = {
  environmentId?: string
  sshTargetId?: string
  abort: AbortController
  offRemoval?(): void
  offGeneration?(): void
  subscription?: RemoteRuntimeTransportSubscription
  route?: PairedRuntimeBrowserNetworkRoute
  ssh?: LocalSshBrowserRoute
}

function applyPage(ids: Set<string> | undefined, { page, held }: HostedPage) {
  if (held) {
    ids?.add(page)
  } else {
    ids?.delete(page)
  }
}

function isBridgeQuery(
  call: HostedCall | HostedBridgeQuery | HostedChange
): call is HostedBridgeQuery {
  return call.op === 'candidates' || call.op === 'bridgeSupport'
}

function subscriptionCallbacks(
  id: string,
  notify: (event: HostedEvent) => void
): RemoteRuntimeTransportSubscriptionCallbacks {
  return {
    onResponse: (response) => notify({ id, op: 'response', response }),
    onError: (error) => notify({ id, op: 'error', code: error.code, message: error.message }),
    onClose: (code, reason) => notify({ id, op: 'closed', code, reason })
  }
}

function hostedServers(servers: { environmentId: string; viewHost?: string }[]) {
  const pages = new Map(servers.map(({ environmentId }) => [environmentId, new Set<string>()]))
  return {
    pages,
    restoreHeldServers() {
      for (const { environmentId, viewHost } of servers) {
        if (viewHost && !pairedTeammateViewHost(environmentId) && teamSharingOn()) {
          bindPairedTeammateView(teammateViewKeyOf(environmentId), viewHost)
        }
      }
    },
    heldBrowserEnvironments: () => pages.keys(),
    hostsBrowserPage: (environmentId: string, page: string) =>
      pages.get(environmentId)?.has(page) ?? false,
    browserHostClientId: (environmentId: string) =>
      pages.has(environmentId) ? peekBrowserClientHostId() : null
  }
}

export function createHostedBrowserSockets(
  root: string,
  control: BackendPortRpc,
  closeHost: PlacementHost['closeHost'],
  servers: Parameters<typeof hostedServers>[0] = []
) {
  const bridge = createHostedBridge(root, control)
  const { pages, ...hosts } = hostedServers(servers)
  const handles = new Map<string, Handle>()
  const sshHandlesByTarget = new Map<string, string>()
  async function close(id: string) {
    const handle = handles.get(id)
    if (!handle) {
      return
    }
    handles.delete(id)
    if (handle.sshTargetId && sshHandlesByTarget.get(handle.sshTargetId) === id) {
      sshHandlesByTarget.delete(handle.sshTargetId)
    }
    handle.offRemoval?.()
    handle.offGeneration?.()
    handle.abort.abort()
    handle.subscription?.close()
    await (handle.ssh ?? handle.route)?.close()
  }

  async function openSshRoute(id: string, targetId: string, signal: AbortSignal) {
    const previousId = sshHandlesByTarget.get(targetId)
    if (previousId && previousId !== id) {
      await close(previousId).catch(() => {})
    }
    signal.throwIfAborted()
    const abort = new AbortController()
    const cancel = () => void close(id).catch(() => {})
    const handle: Handle = { sshTargetId: targetId, abort }
    handles.set(id, handle)
    sshHandlesByTarget.set(targetId, id)
    signal.addEventListener('abort', cancel, { once: true })
    try {
      await awaitSshStartupReady()
      const dependencies = await localSshBrowserRouteDependencies()
      abort.signal.throwIfAborted()
      const registry = getSshTargetRegistryStore()
      if (!registry) {
        throw new Error('SSH target registry unavailable')
      }
      if (!registry.getTarget(targetId)) {
        await close(id)
        return { gone: true }
      }
      if (handles.get(id) !== handle) {
        throw new Error('Browser route closed')
      }
      const route = new LocalSshBrowserRoute(targetId, {
        ...dependencies,
        createProxy: createRemoteBrowserHttpsProxy
      })
      handle.ssh = route
      const endpoint = await route.listen()
      abort.signal.throwIfAborted()
      if (handles.get(id) !== handle) {
        await route.close().catch(() => {})
        throw new Error('Browser route closed')
      }
      return endpoint
    } catch (error) {
      await close(id)
      throw error
    } finally {
      signal.removeEventListener('abort', cancel)
    }
  }

  async function resolve({ environmentId, pairingRevision }: HostedServer, signal: AbortSignal) {
    const environment = answersTeammateViewHere(environmentId)
      ? linkTeammateView(environmentId, 'Orca', closeHost)
      : await resolveEnvironment(root, environmentId)
    signal.throwIfAborted()
    if (
      environment.id !== environmentId ||
      (environment.pairingRevision ?? environment.createdAt) !== pairingRevision ||
      isRuntimeEnvironmentManuallyDisconnected(environmentId)
    ) {
      throw new Error('Browser host pairing changed or disconnected')
    }
    const held = browserHostIdleStopRefusal(environmentId)
    if (held) {
      throw held
    }
    return getPreferredPairedRuntimeConnection(environment)
  }

  async function invoke(params: unknown, signal: AbortSignal) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Only the desktop control port sends these operations.
    const call = params as HostedCall | HostedBridgeQuery | HostedChange
    if (call.op === 'change') {
      if (call.page === undefined) {
        pages.delete(call.environmentId)
      } else {
        applyPage(pages.get(call.environmentId), { page: call.page, held: call.held === true })
      }
      return
    }
    if (isBridgeQuery(call)) {
      return bridge.query(call, signal)
    }
    const { id } = call
    const current = handles.get(id)
    switch (call.op) {
      case 'sshRoute':
        if (current?.ssh) {
          return current.ssh.listen()
        }
        break
      case 'probe':
        if (!current?.ssh) {
          throw new Error('Browser route closed')
        }
        return current.ssh.probeForwarding()
      case 'route':
        if (current?.route) {
          return current.route.reconnect()
        }
        break
      case 'bridge':
      case 'lease':
        break
      case 'suspend':
        return current?.route?.suspend()
      case 'close':
        return close(id)
      case 'request':
        if (!current?.subscription?.sendRequest) {
          throw new Error('Browser lease closed')
        }
        if (call.membership && current.environmentId) {
          applyPage(pages.get(current.environmentId), call.membership)
        }
        return current.subscription
          .sendRequest(call.method, call.params, call.timeoutMs, call.idlePassive)
          .catch((error: unknown) => {
            if (error instanceof RemoteRuntimeClientError) {
              return { code: error.code, message: error.message }
            }
            throw error
          })
    }
    if (current) {
      throw new Error('Duplicate browser handle')
    }
    if (call.op === 'sshRoute') {
      return openSshRoute(id, call.targetId, signal)
    }
    const { environmentId } = call
    if (call.op === 'lease') {
      pages.set(call.environmentId, new Set(call.heldPages))
    }
    const abort = new AbortController()
    const cancel = () => void close(id).catch(() => {})
    const retireHandle = () => {
      void control.call(HOSTED_BROWSER_EVENT, { id, op: 'closed' }).catch(() => {})
      cancel()
    }
    const notify = (event: HostedEvent) => {
      void control.call(HOSTED_BROWSER_EVENT, event, abort.signal).catch(cancel)
    }
    // First control connection after restart also advances transport generation, without retiring the pairing.
    const incarnation = getRuntimeEnvironmentCapabilityIncarnation(environmentId)
    const retire = (removed: string) => {
      if (removed === environmentId) {
        retireHandle()
      }
    }
    const offRemoval = onRuntimeEnvironmentRemoved(retire)
    const offGeneration = onRuntimeEnvironmentTransportGenerationRetired((retired) => {
      if (
        retired === environmentId &&
        (getRuntimeEnvironmentCapabilityIncarnation(retired) !== incarnation ||
          isRuntimeEnvironmentManuallyDisconnected(retired))
      ) {
        retire(retired)
      }
    })
    const handle: Handle = { environmentId, abort, offRemoval, offGeneration }
    handles.set(id, handle)
    signal.addEventListener('abort', cancel, { once: true })
    try {
      signal.throwIfAborted()
      if (call.op === 'route') {
        const connection = await resolve(call, abort.signal)
        abort.signal.throwIfAborted()
        const route = new PairedRuntimeBrowserNetworkRoute({
          environmentId,
          connection,
          createProxy: createRemoteBrowserHttpsProxy,
          lease: call.lease,
          executionHost: call.executionHost,
          executionHostRevision:
            call.executionHost.kind === 'native' ? call.executionHost.revision : 0,
          onUnavailable: (error) => notify({ id, op: 'unavailable', message: error.message })
        })
        handle.route = route
        return await route.start()
      }
      const finishSubscription = (subscription: RemoteRuntimeTransportSubscription) => {
        if (abort.signal.aborted) {
          subscription.close()
          abort.signal.throwIfAborted()
        }
        handle.subscription = subscription
        return subscription.requestId
      }
      const callbacks = subscriptionCallbacks(id, notify)
      if (call.op === 'bridge') {
        return finishSubscription(
          await bridge.open(call.environmentId, callbacks, abort.signal, retireHandle)
        )
      }
      // Placement normally establishes the host's protocol and relay link. A fresh core has neither.
      const { timeoutMs } = call
      const started = performance.now()
      if (await restoringHost(call)) {
        throw new RemoteRuntimeClientError(
          'remote_runtime_unavailable',
          'Browser host is being restored'
        )
      }
      abort.signal.throwIfAborted()
      let connection = await resolve(call, abort.signal)
      if (
        !answersTeammateViewHere(environmentId) &&
        !getRuntimeEnvironmentStatusSnapshot(environmentId)?.status
      ) {
        const status = await getRuntimeEnvironmentStatus(
          root,
          environmentId,
          timeoutMs,
          {
            observeOnly: true,
            signal: abort.signal,
            expectedEnvironmentPairingRevision: call.pairingRevision
          },
          false
        )
        if (!status.ok) {
          throw new RemoteRuntimeClientError(status.error.code, status.error.message)
        }
        connection = await resolve(call, abort.signal)
      }
      const remaining = Math.ceil(timeoutMs - (performance.now() - started))
      if (remaining <= 0) {
        throw new RemoteRuntimeClientError(
          'runtime_timeout',
          'Browser host lease attach timed out.'
        )
      }
      return finishSubscription(
        await subscribePreparedRemoteRuntimeTransport(
          environmentId,
          connection,
          'browser.clientHost.attach',
          call.params,
          remaining,
          callbacks,
          { clientCapabilities: call.clientCapabilities, signal: abort.signal }
        )
      )
    } catch (error) {
      await close(id)
      if (call.op !== 'route' && error instanceof RemoteRuntimeClientError) {
        return { code: error.code, message: error.message }
      }
      throw error
    } finally {
      signal.removeEventListener('abort', cancel)
    }
  }
  return {
    installBridge: bridge.install,
    invoke,
    ...hosts,
    dispose: async () => {
      pages.clear()
      bridge.dispose()
      await Promise.allSettled([...handles.keys()].map(close))
    }
  }
}
