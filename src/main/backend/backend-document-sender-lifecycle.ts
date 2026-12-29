import { closePlainSshTerminalsOwnedBy } from '../ssh/plain-ssh-terminal/plain-ssh-terminal-sessions'
import {
  createBackendSyntheticSenderRegistry,
  type BackendSyntheticSenderRegistry
} from './backend-core-ipc-host'
import { BACKEND_EPHEMERAL_VM_WRITES } from '#shared/backend/backend-ephemeral-vm-ipc-channels'
import type { BackendDocumentDelivery } from './backend-document-delivery'
import { isDocumentPushChannel } from '#shared/backend/backend-document-ipc'
import type { BackendDocumentBinding } from '#shared/backend/backend-service-contract'
import { BACKEND_FILESYSTEM_UNINTERRUPTED_WRITE_CHANNELS } from '#shared/backend/backend-filesystem-ipc-channels'
import { BACKEND_SHUTDOWN_CHECKPOINT_CHANNEL } from '#shared/backend/backend-control-lane'

const durable = new Set<string>([
  ...BACKEND_EPHEMERAL_VM_WRITES,
  ...BACKEND_FILESYSTEM_UNINTERRUPTED_WRITE_CHANNELS,
  BACKEND_SHUTDOWN_CHECKPOINT_CHANNEL
])

export class BackendDocumentSenderLifecycle {
  private readonly deviceSenders = new WeakMap<
    BackendDocumentDelivery,
    BackendSyntheticSenderRegistry
  >()
  private readonly live = new Map<
    number,
    { id: string; port?: BackendDocumentBinding; delivery?: BackendDocumentDelivery }
  >()

  constructor(
    private readonly cleanup: (senderId: number, port?: BackendDocumentBinding) => void
  ) {}

  current(senderId: number): string | undefined {
    return this.live.get(senderId)?.id
  }

  open(senderId: number, id: string): void {
    if (this.current(senderId) !== id) {
      this.close(senderId)
      this.live.set(senderId, { id })
    }
  }

  admit(port: BackendDocumentBinding, delivery?: BackendDocumentDelivery): boolean {
    const owner = this.live.get(port.webContentsId)
    if (!owner || owner.id !== port.documentId) {
      return false
    }
    if (owner.port) {
      this.retire(owner.port)
    }
    owner.port = port
    owner.delivery = delivery
    return true
  }

  fullDelivery(senderId: number): BackendDocumentDelivery | undefined {
    const owner = this.live.get(senderId)
    return owner?.port?.trust === 'full' ? owner.delivery : undefined
  }

  delivery(port: BackendDocumentBinding): BackendDocumentDelivery | undefined {
    const owner = this.live.get(port.webContentsId)
    return owner?.port === port ? owner.delivery : undefined
  }

  // A stream ends even when only the port is replaced and the same document reconnects.
  deviceSender(port: BackendDocumentBinding): Electron.WebContents | undefined {
    const delivery = this.delivery(port)
    if (!delivery || delivery.signal.aborted || port.trust !== 'full') {
      return
    }
    let senders = this.deviceSenders.get(delivery)
    if (!senders) {
      senders = createBackendSyntheticSenderRegistry({
        push: (id, channel, args) => this.push(id, channel, args)
      })
      this.deviceSenders.set(delivery, senders)
      delivery.signal.addEventListener('abort', senders.dispose, { once: true })
    }
    return senders.get(port.webContentsId)
  }

  retire(port: BackendDocumentBinding): void {
    const owner = this.live.get(port.webContentsId)
    if (owner?.port === port) {
      if (owner.delivery) {
        closePlainSshTerminalsOwnedBy(port.webContentsId)
      }
      owner.port = undefined
      owner.delivery?.close()
      owner.delivery = undefined
    }
  }

  broadcast(channel: string, args: unknown[]): void {
    for (const id of this.live.keys()) {
      this.push(id, channel, args)
    }
  }

  push(senderId: number, channel: string, args: unknown[]): boolean {
    if (!isDocumentPushChannel(channel)) {
      return false
    }
    return !!this.fullDelivery(senderId)?.send({ t: 'push', c: channel, p: args })
  }

  authorize(params: unknown): unknown {
    if (!params || typeof params !== 'object' || !('senderId' in params) || params.senderId === 0) {
      return params
    }
    if (
      typeof params.senderId === 'number' &&
      'documentId' in params &&
      typeof params.documentId === 'string' &&
      params.documentId === this.current(params.senderId)
    ) {
      return params
    }
    if ('channel' in params && typeof params.channel === 'string' && durable.has(params.channel)) {
      return { ...params, senderId: 0 }
    }
    throw new Error('The document has ended.')
  }

  close(senderId: number, id = this.current(senderId)): void {
    const owner = this.live.get(senderId)
    if (owner && owner.id === id) {
      this.live.delete(senderId)
      owner.delivery?.close()
      this.cleanup(senderId, owner.port)
    }
  }

  dispose(): void {
    for (const id of this.live.keys()) {
      this.close(id)
    }
  }
}
