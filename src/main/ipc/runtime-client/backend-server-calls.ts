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
  const streams = new Map<
    string,
    (event: DownloadEvent, revision: number) => Promise<Uint8Array | null>
  >()
  const invoke = (request: ServerRequest, signal?: AbortSignal) =>
    backend.callRuntimeControl(SERVER_CALL, request, signal)
  // Settings works on the logins of the server's next tab, before any tab is open.
  registerPairedRuntimeBrowserNextTabPlacement(async (selector) =>
    BrowserPageCreationPlacement.parse(
      await backend.callRuntimeControl(BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD, {
        channel: 'runtimeEnvironments:prepareBrowserClientHostPlacement',
        senderId: 0,
        args: [{ selector, preference: 'auto', requireStatus: true, nextTab: true }]
      })
    )
  )
  installDesktopServerCalls({
    async call(...args) {
      const [, selector, method, params, timeoutMs, revision, , options] = args
      const { signal, background, wake, wakeBudget, personAsked, pairing, fromWindow } =
        options ?? {}
      const expectedEnvironmentRuntimeId = options?.expectedEnvironmentRuntimeId
      const call = { selector, method, params, timeoutMs, revision: revision ?? pairing?.revision }
      const request: ServerRequest = {
        op: 'call',
        ...call,
        incarnation: pairing?.incarnation,
        fromWindow,
        options: { background, wake, wakeBudget, personAsked, expectedEnvironmentRuntimeId }
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Only the private core port answers this request.
      const reply = (await invoke(request, signal)) as {
        response: RuntimeRpcResponse<unknown>
        revision?: number
        incarnation: string
      }
      const { response } = reply
      signal?.throwIfAborted()
      if (pairing) {
        pairing.revision ??= reply.revision
        pairing.incarnation ??= reply.incarnation
      }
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
    async subscribe(pairing, ...args) {
      const [, selector, , params, timeoutMs, callbacks, current, signal] = args
      const id = randomUUID()
      const controller = new AbortController()
      const lifetime = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
      const acks: ((bytes: Uint8Array | null) => void)[] = []
      streams.set(id, async (event, revision) => {
        pairing.revision ??= revision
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
      const download = { id, selector, params, timeoutMs, revision: pairing.revision }
      void invoke({ op: 'download', ...download }, lifetime)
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
    const { id, event, revision } = params as { id: string; event: DownloadEvent; revision: number }
    return streams.get(id)?.(event, revision) ?? null
  }
}
