import type { DocumentDeliveryEndpoint } from '#shared/backend/document-delivery-endpoint'
import { serialize } from 'node:v8'
import type { BackendStreamFrame } from '#shared/backend/backend-terminal-port-contract'

const MAX_UNCONFIRMED_BYTES = 8 * 1024 * 1024

// A replacement port in the same WebContents must never inherit the previous stream controls.
let nextHostId = 0

export class BackendDocumentDelivery {
  readonly hostId = --nextHostId
  private sent = 0
  private confirmed = 0
  private readonly lifetime = new AbortController()
  readonly signal = this.lifetime.signal

  constructor(private readonly post: (frame: BackendStreamFrame) => boolean) {}

  confirm(total: unknown): void {
    if (typeof total === 'number' && total > this.confirmed && total <= this.sent) {
      this.confirmed = total
    }
  }

  close(): void {
    this.lifetime.abort()
  }

  readonly send = (
    frame: BackendStreamFrame,
    policy: 'unlimited' | 'snapshot' | 'update' = 'unlimited'
  ): boolean => {
    if (this.signal.aborted) {
      return false
    }
    // Device pictures already have an exact byte length. Don't serialize the entire picture twice.
    const picture = frame.t === 'push' && Array.isArray(frame.p) ? frame.p[0] : null
    const size =
      picture?.bytes instanceof ArrayBuffer
        ? picture.bytes.byteLength + 128
        : serialize(frame).byteLength
    // An opening snapshot may itself exceed the budget. Let it through on an empty port.
    if (
      policy !== 'unlimited' &&
      (this.sent !== this.confirmed || policy !== 'snapshot') &&
      this.sent - this.confirmed + size > MAX_UNCONFIRMED_BYTES
    ) {
      return false
    }
    const bytes = this.sent + size
    if (!this.post({ ...frame, bytes })) {
      return false
    }
    this.sent = bytes
    return true
  }
}

export function serverStreamEndpoint(
  delivery: BackendDocumentDelivery,
  subscriptionId: string
): DocumentDeliveryEndpoint {
  const end = new AbortController()
  const signal = AbortSignal.any([delivery.signal, end.signal])
  const isGone = () => signal.aborted
  let ended = false
  return {
    hostId: delivery.hostId,
    isGone,
    isCurrent: () => !isGone(),
    watchRetirement: () => {
      const watch = new AbortController()
      const retire = () => watch.abort()
      if (signal.aborted) {
        retire()
      } else {
        signal.addEventListener('abort', retire, { once: true })
      }
      return { signal: watch.signal, dispose: () => signal.removeEventListener('abort', retire) }
    },
    send(channel, payload) {
      if (ended || isGone()) {
        return
      }
      const closing =
        !!payload && typeof payload === 'object' && 'type' in payload && payload.type === 'close'
      ended = closing
      if (
        !delivery.send({ t: 'server', c: channel, p: payload }, closing ? 'unlimited' : 'update')
      ) {
        ended = true
        end.abort()
        delivery.send({ t: 'server', c: channel, p: { subscriptionId, type: 'close' } })
      }
    }
  }
}
