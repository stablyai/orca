import type { DurablePushStore, QueuedPushDelivery } from './durable-push-store.js'
import type { ApnsClient } from '../providers/apns/apns-client.js'
import type { PushDeviceRegistryStore } from '../devices/device-registry-store.js'
import type { FcmClient } from '../providers/fcm/fcm-client.js'
import { fingerprintLogPrefix } from '../host-auth/host-fingerprint.js'
import { buildPushDelivery } from './push-delivery-message.js'
import { receiptRecipient } from './receipt-recipient.js'
import { edgeReceiptSlot } from '@orca-cloud/push-contract/edge-host-slot'
import type { EdgeReceiptQuery } from '@orca-cloud/push-contract/edge-link-messages'
import type { PushProviderOutcome } from '../providers/push-provider-outcome.js'

export type PushDispatcherOptions = {
  devices: PushDeviceRegistryStore
  apns?: ApnsClient
  fcm?: FcmClient
  onOutcome?: (outcome: PushProviderOutcome['status']) => void
  // Asks the push edge about a receipt it issued.
  edgeCovers?: (query: EdgeReceiptQuery) => Promise<boolean>
}

// Retires the registration when the provider says the token is gone.
export class PushDispatcher {
  constructor(private readonly options: PushDispatcherOptions) {}

  async sendOnce(
    queued: QueuedPushDelivery,
    store: DurablePushStore
  ): Promise<(PushProviderOutcome & { recipient?: string }) | { status: 'covered' }> {
    const { notification, collapseId } = queued
    if (notification.kind === 'dismiss' && !notification.notificationId) {
      // The phone finds what to clear by an ID that only the accepting instance had.
      return { status: 'covered' }
    }
    const delivery = { ...buildPushDelivery(queued), collapseId }
    const device = await this.options.devices.findById(delivery.registrationId)
    if (!device || device.dead) {
      return { status: 'dead', reason: 'registration_unavailable' }
    }
    const { receipt } = notification
    if (
      receipt &&
      receipt !== 'request' &&
      (await this.covers(store, receipt, receiptRecipient(receipt, device), delivery.sound).catch(
        () => false
      ))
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

  private async covers(
    store: DurablePushStore,
    receiptId: string,
    recipient: string,
    sound?: boolean
  ): Promise<boolean> {
    const { edgeCovers } = this.options
    return edgeCovers && edgeReceiptSlot(receiptId) !== null
      ? await edgeCovers({ receiptId, recipient, silent: sound === false })
      : await store.covers(receiptId, recipient, sound)
  }
}
