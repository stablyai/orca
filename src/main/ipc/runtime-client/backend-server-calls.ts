import { parseRelayedWslHostEnvironmentId } from '#shared/remote-runtime/relay/relayed-wsl-host-id'
import { translateMain } from '../../i18n/main-i18n'
import { errorMessage } from '#shared/errors/error-message'
import { randomUUID } from 'node:crypto'
import { BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD } from '#shared/backend/backend-document-ipc'
import { SERVER_CALL, SERVER_EVENT, type ServerRequest } from '#shared/backend/backend-server-calls'
import { BrowserPageCreationPlacement } from '#shared/browser/client-hosting/browser-client-host-placement'
import { registerPairedRuntimeBrowserNextTabPlacement } from '../../browser/client-hosts/lifecycle/paired-runtime-browser-client-host-state'
import type { RuntimeRpcResponse } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import {
  installDesktopServerCalls,
  type DesktopServerCalls
} from '../../runtime/environments/requests/desktop-server-calls'
import type {
  BackendRuntimeControlClient,
  BackendRuntimeForwarder
} from './backend-runtime-forwarding'

type DownloadEvent = Parameters<Parameters<DesktopServerCalls['subscribe']>[6]['onEvent']>[0]

export function installBackendServerCalls(
  backend: BackendRuntimeControlClient,
  forward: BackendRuntimeForwarder['handleRuntimeControl']
): BackendRuntimeForwarder['handleRuntimeControl'] {
  const streams = new Map<string, (event: DownloadEvent) => Promise<Uint8Array | null>>()
  const invoke = (request: ServerRequest, signal?: AbortSignal) =>
    backend.callRuntimeControl(SERVER_CALL, request, signal)
  // Settings works on the logins of the server's next tab, before any tab is open.
  registerPairedRuntimeBrowserNextTabPlacement(async (selector) =>
    BrowserPageCreationPlacement.parse(
      await backend.callRuntimeControl(BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD, {
        channel: 'runtimeEnvironments:prepareBrowserClientHostPlacement',
        senderId: 0,
        args: [{ selector, preference: 'auto', requireStatus: true }]
      })
    )
  )
  installDesktopServerCalls({
    async revision(selector, signal) {
      const revision = await invoke({ op: 'revision', selector }, signal)
      if (typeof revision !== 'number') {
        throw new Error('Invalid server pairing revision.')
      }
      return revision
    },
    async call(_root, selector, method, params, timeoutMs, revision, _envelope, options) {
      const { signal, background, wake, wakeBudget, personAsked } = options ?? {}
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The private control peer returns callRuntimeEnvironment's response unchanged.
      const response = (await invoke(
        {
          op: 'call',
          selector,
          method,
          params,
          timeoutMs,
          revision,
          background,
          wake,
          wakeBudget,
          personAsked
        },
        signal
      )) as RuntimeRpcResponse<unknown>
      // Only main has the desktop language catalog.
      if (
        !response.ok &&
        response.error.code === 'runtime_manually_disconnected' &&
        parseRelayedWslHostEnvironmentId(selector)
      ) {
        response.error.message = translateMain(
          'relayedWsl.errors.computerDisconnected',
          response.error.message
        )
      }
      return response
    },
    async subscribe(
      revision,
      _root,
      selector,
      _method,
      params,
      timeoutMs,
      callbacks,
      current,
      signal
    ) {
      const id = randomUUID()
      const controller = new AbortController()
      const lifetime = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
      const acks: ((bytes: Uint8Array | null) => void)[] = []
      streams.set(id, async (event) => {
        if (lifetime.aborted || current?.() === false) {
          return null
        }
        // The file writer acknowledges in order. Each reply carries that frame's disk ack.
        const ack =
          event.type === 'binary'
            ? new Promise<Uint8Array | null>((resolve) => acks.push(resolve))
            : null
        callbacks.onEvent(event)
        return ack
      })
      void invoke({ op: 'download', id, selector, params, timeoutMs, revision }, lifetime)
        .then(
          () => {
            if (!lifetime.aborted) {
              callbacks.onClose()
            }
          },
          (error: unknown) => {
            if (!lifetime.aborted) {
              callbacks.onEvent({
                type: 'error',
                code: 'connection_error',
                message: errorMessage(error)
              })
            }
          }
        )
        .finally(() => {
          streams.delete(id)
          for (const ack of acks) {
            ack(null)
          }
        })
      return {
        requestId: id,
        close: () => controller.abort(),
        sendBinary(bytes) {
          const ack = acks.shift()
          ack?.(bytes)
          return !!ack
        }
      }
    }
  })
  return async (method, params, signal) => {
    if (method !== SERVER_EVENT) {
      return forward(method, params, signal)
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Only the private core port delivers server stream events.
    const { id, event } = params as { id: string; event: DownloadEvent }
    return streams.get(id)?.(event) ?? null
  }
}
