import { createHash } from 'node:crypto'
import type { DurablePushStore, QueuedPushDelivery } from './durable-push-store.js'
import type { ApnsClient } from '../providers/apns/apns-client.js'
import type {
  PushDeviceRegistryStore,
  PushDeviceRegistration
} from '../devices/device-registry-store.js'
import type { FcmClient } from '../providers/fcm/fcm-client.js'
import { fingerprintLogPrefix } from '../host-auth/host-fingerprint.js'
import { buildPushDelivery } from './push-delivery-message.js'
import type { PushProviderOutcome } from '../providers/push-provider-outcome.js'

export type PushDispatcherOptions = {
  devices: PushDeviceRegistryStore
  apns?: ApnsClient
  fcm?: FcmClient
  onOutcome?: (outcome: PushProviderOutcome['status']) => void
}

function receiptRecipient(id: string, device: PushDeviceRegistration): string {
  const environment =
    device.platform === 'ios' ? (device.apnsEnvironment ?? 'production') : undefined
  return createHash('sha256')
    .update(JSON.stringify([id, device.platform, environment, device.token]))
    .digest('hex')
}

// Retires the registration when the provider says the token is gone.
export class PushDispatcher {
  constructor(private readonly options: PushDispatcherOptions) {}

  async sendOnce(
    queued: QueuedPushDelivery,
    store: DurablePushStore
  ): Promise<(PushProviderOutcome & { recipient?: string }) | { status: 'covered' }> {
    const delivery = buildPushDelivery(queued)
    const device = await this.options.devices.findById(delivery.registrationId)
    if (!device || device.dead) {
      return { status: 'dead', reason: 'registration_unavailable' }
    }
    const { receipt } = queued.notification
    if (
      receipt &&
      receipt !== 'request' &&
      (await store
        .covers(receipt, receiptRecipient(receipt, device), delivery.sound)
        .catch(() => false))
    ) {
      return { status: 'covered' }
    }
    let outcome: PushProviderOutcome
    if (device.platform === 'ios') {
      outcome = this.options.apns
        ? await this.options.apns.send(delivery, {
            token: device.token,
            apnsEnvironment: device.apnsEnvironment ?? 'production'
          })
        : { status: 'error', reason: 'apns_not_configured' }
    } else {
      outcome = this.options.fcm
        ? await this.options.fcm.send(delivery, { token: device.token })
        : { status: 'error', reason: 'fcm_not_configured' }
    }
    this.options.onOutcome?.(outcome.status)
    if (outcome.status === 'dead') {
      await this.options.devices.markDead(device)
    }
    if (outcome.status !== 'sent') {
      console.warn(
        JSON.stringify({
          event: 'orca_push_delivery_failed',
          platform: device.platform,
          status: outcome.status,
          reason: outcome.reason,
          host: fingerprintLogPrefix(delivery.hostFingerprint)
        })
      )
    }
    return outcome.status === 'sent' && receipt === 'request'
      ? { ...outcome, recipient: receiptRecipient(queued.id, device) }
      : outcome
  }
}
