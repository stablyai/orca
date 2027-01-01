import type { BackendPort } from '#shared/backend/backend-port-rpc-core'
import {
  BACKEND_PORT_DELIVERY,
  BACKEND_PORT_REQUEST,
  type BackendConnectionPurpose,
  type BackendPortDelivery
} from '#shared/backend/backend-service-constants'

export class BackendPortAcquisitionError extends Error {
  constructor(
    message: string,
    readonly fatal: boolean
  ) {
    super(message)
    this.name = 'BackendPortAcquisitionError'
  }
}

export type AcquiredBackendPort = {
  port: MessagePort
  incarnation: string
}

export type BackendPortIpcRenderer = {
  invoke(channel: string, ...args: unknown[]): Promise<unknown>
  on(
    channel: string,
    listener: (event: { ports: readonly MessagePort[] }, data: Partial<BackendPortDelivery>) => void
  ): unknown
  removeListener(
    channel: string,
    listener: (event: { ports: readonly MessagePort[] }, data: Partial<BackendPortDelivery>) => void
  ): unknown
}

/**
 * Nonce-correlated per-document MessagePort handshake: listens on the delivery channel before
 * requesting the port from main so an immediate transfer cannot race ahead of the listener.
 */
export function acquireBackendPort(options: {
  ipc: BackendPortIpcRenderer
  purpose: BackendConnectionPurpose
  nonce?: string
  signal?: AbortSignal
  requestChannel?: string
  responseChannel?: string
}): Promise<AcquiredBackendPort> {
  const {
    ipc,
    purpose,
    nonce = crypto.randomUUID(),
    signal,
    requestChannel = BACKEND_PORT_REQUEST,
    responseChannel = BACKEND_PORT_DELIVERY
  } = options

  if (signal?.aborted) {
    return Promise.reject(
      signal.reason instanceof Error
        ? signal.reason
        : new Error('Usage disconnected. Try again after it reconnects.')
    )
  }

  return new Promise<AcquiredBackendPort>((resolve, reject) => {
    let settled = false

    const cleanup = (): void => {
      ipc.removeListener(responseChannel, onDelivery)
      signal?.removeEventListener('abort', onAbort)
    }

    const finishResolve = (result: AcquiredBackendPort): void => {
      if (settled) {
        result.port.close()
        return
      }
      settled = true
      cleanup()
      resolve(result)
    }

    const finishReject = (error: Error): void => {
      if (settled) {
        return
      }
      settled = true
      cleanup()
      reject(error)
    }

    const onAbort = (): void => {
      finishReject(
        signal?.reason instanceof Error
          ? signal.reason
          : new Error('Usage disconnected. Try again after it reconnects.')
      )
    }

    const onDelivery = (
      event: { ports: readonly MessagePort[] },
      data: Partial<BackendPortDelivery> | undefined
    ): void => {
      if (data?.token !== nonce) {
        return
      }
      const [port, ...surplus] = event.ports
      for (const extra of surplus) {
        extra.close()
      }
      if (typeof data.error === 'string' && data.error.length > 0) {
        port?.close()
        finishReject(new BackendPortAcquisitionError(data.error, data.fatal === true))
        return
      }
      if (!port || typeof data.incarnation !== 'string' || data.incarnation.length === 0) {
        port?.close()
        finishReject(
          new Error(`Backend port response '${responseChannel}' did not include a port.`)
        )
        return
      }
      finishResolve({ port, incarnation: data.incarnation })
    }

    ipc.on(responseChannel, onDelivery)
    signal?.addEventListener('abort', onAbort, { once: true })

    void ipc.invoke(requestChannel, nonce, purpose).catch((error: unknown) => {
      finishReject(error instanceof Error ? error : new Error(String(error)))
    })
  })
}

export function adaptRendererPort(port: MessagePort): BackendPort {
  return {
    postMessage: (message, transfer) =>
      transfer ? port.postMessage(message, [transfer]) : port.postMessage(message),
    onMessage(listener) {
      const receive = (event: MessageEvent): void => {
        for (const unexpected of event.ports ?? []) {
          unexpected.close()
        }
        listener(event.data)
      }
      port.addEventListener('message', receive)
      port.start()
      return () => port.removeEventListener('message', receive)
    },
    onClose(listener) {
      port.addEventListener('close', listener)
      return () => port.removeEventListener('close', listener)
    },
    close: () => port.close()
  }
}
