import {
  HOSTED_BROWSER_EVENT,
  type HostedCall,
  type HostedEvent,
  type HostedServer
} from '#shared/backend/backend-hosted-browser'
import type { BackendPortRpc } from '#shared/backend/backend-port-rpc'
import { resolveEnvironment } from '#shared/remote-runtime/host-store/runtime-environment-store'
import { getPreferredPairedRuntimeConnection } from '#shared/remote-runtime/host-catalog/runtime-environments'
import type { RemoteRuntimeTransportSubscription } from '#shared/remote-runtime/requests/remote-runtime-subscription-contract'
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
import { linkTeammateView } from '../runtime/environments/teammate-view/teammate-view-browser-host'

type Handle = {
  abort: AbortController
  stop: () => void
  subscription?: RemoteRuntimeTransportSubscription
  route?: PairedRuntimeBrowserNetworkRoute
}

export function createHostedBrowserSockets(root: string, control: BackendPortRpc) {
  const handles = new Map<string, Handle>()
  async function close(id: string) {
    const handle = handles.get(id)
    if (!handle) {
      return
    }
    handles.delete(id)
    handle.stop()
    handle.abort.abort()
    handle.subscription?.close()
    await handle.route?.close()
  }

  async function resolve({ environmentId, pairingRevision }: HostedServer, signal: AbortSignal) {
    const environment = answersTeammateViewHere(environmentId)
      ? linkTeammateView(environmentId, 'Orca')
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
    const call = params as HostedCall
    const { id } = call
    const current = handles.get(id)
    switch (call.op) {
      case 'lease':
      case 'route':
        break
      case 'close':
        return close(id)
      case 'request':
        if (!current?.subscription?.sendRequest) {
          throw new Error('Browser lease closed')
        }
        return current.subscription
          .sendRequest(call.method, call.params, call.timeoutMs, call.idlePassive)
          .catch((error: unknown) => {
            if (error instanceof RemoteRuntimeClientError) {
              return { code: error.code, message: error.message }
            }
            throw error
          })
      case 'suspend':
        return current?.route?.suspend()
      case 'reconnect':
        if (!current?.route) {
          throw new Error('Browser route closed')
        }
        return current.route.reconnect()
    }
    if (current) {
      throw new Error('Duplicate browser handle')
    }
    const abort = new AbortController()
    const send = (event: HostedEvent) => control.call(HOSTED_BROWSER_EVENT, event, abort.signal)
    const notify = (event: HostedEvent) => {
      void send(event)
        .catch(() => close(id))
        .catch(() => {})
    }
    // First control connection after restart also advances transport generation, without retiring the pairing.
    const incarnation = getRuntimeEnvironmentCapabilityIncarnation(call.environmentId)
    const retire = (environmentId: string) => {
      if (environmentId === call.environmentId) {
        void control.call(HOSTED_BROWSER_EVENT, { id, op: 'closed' }).catch(() => {})
        void close(id).catch(() => {})
      }
    }
    const offRemoval = onRuntimeEnvironmentRemoved(retire)
    const offGeneration = onRuntimeEnvironmentTransportGenerationRetired((retired) => {
      if (
        retired === call.environmentId &&
        (getRuntimeEnvironmentCapabilityIncarnation(retired) !== incarnation ||
          isRuntimeEnvironmentManuallyDisconnected(retired))
      ) {
        retire(retired)
      }
    })
    const handle: Handle = {
      abort,
      stop() {
        offRemoval()
        offGeneration()
      }
    }
    handles.set(id, handle)
    const cancel = () => void close(id).catch(() => {})
    signal.addEventListener('abort', cancel, { once: true })
    try {
      signal.throwIfAborted()
      if (call.op === 'route') {
        const route = new PairedRuntimeBrowserNetworkRoute({
          environmentId: call.environmentId,
          connection: () => resolve(call, abort.signal),
          lease: call.lease,
          executionHost: call.executionHost,
          executionHostRevision:
            call.executionHost.kind === 'native' ? call.executionHost.revision : 0,
          port: call.port,
          ownsProcess: async (pid) => (await send({ id, op: 'ownsProcess', pid })) === true,
          onUnavailable: (error) => notify({ id, op: 'unavailable', message: error.message })
        })
        handle.route = route
        return await route.start()
      }
      // Placement normally establishes the host's protocol and relay link. A fresh core has neither.
      const started = performance.now()
      let connection = await resolve(call, abort.signal)
      if (
        !answersTeammateViewHere(call.environmentId) &&
        !getRuntimeEnvironmentStatusSnapshot(call.environmentId)?.status
      ) {
        const status = await getRuntimeEnvironmentStatus(
          root,
          call.environmentId,
          call.timeoutMs,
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
      const remaining = Math.ceil(call.timeoutMs - (performance.now() - started))
      if (remaining <= 0) {
        throw new RemoteRuntimeClientError(
          'runtime_timeout',
          'Browser host lease attach timed out.'
        )
      }
      const subscription = await subscribePreparedRemoteRuntimeTransport(
        call.environmentId,
        connection,
        'browser.clientHost.attach',
        call.params,
        remaining,
        {
          onResponse: (response) => notify({ id, op: 'response', response }),
          onError: (error) => notify({ id, op: 'error', code: error.code, message: error.message }),
          onClose: (code, reason) => notify({ id, op: 'closed', code, reason })
        },
        { clientCapabilities: call.clientCapabilities, signal: abort.signal }
      )
      if (abort.signal.aborted) {
        subscription.close()
        abort.signal.throwIfAborted()
      }
      handle.subscription = subscription
      return subscription.requestId
    } catch (error) {
      await close(id)
      if (
        call.op === 'route' &&
        call.port &&
        error instanceof Error &&
        'code' in error &&
        error.code === 'EADDRINUSE'
      ) {
        return { occupied: true }
      }
      if (call.op === 'lease' && error instanceof RemoteRuntimeClientError) {
        return { code: error.code, message: error.message }
      }
      throw error
    } finally {
      signal.removeEventListener('abort', cancel)
    }
  }
  return {
    invoke,
    dispose: async () => {
      await Promise.allSettled([...handles.keys()].map(close))
    }
  }
}
