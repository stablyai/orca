import type { ApnsClient } from '../providers/apns/apns-client.js'
import type { PushDeviceRegistryStore } from '../devices/device-registry-store.js'
import type { FcmClient } from '../providers/fcm/fcm-client.js'
import type { WebPushClient, WebPushDevice } from '../providers/webpush/web-push-client.js'
import { fingerprintLogPrefix } from '../host-auth/host-fingerprint.js'
import type { PushDelivery } from './push-delivery-message.js'
import type { PushProviderOutcome } from '../providers/push-provider-outcome.js'

export type PushDispatcherOptions = {
  devices: PushDeviceRegistryStore
  apns?: ApnsClient
  fcm?: FcmClient
  webPush?: WebPushClient
  onOutcome?: (outcome: PushProviderOutcome['status']) => void
}

function parseWebPushDevice(token: string): WebPushDevice | null {
  try {
    const parsed = JSON.parse(token) as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } }
    if (
      typeof parsed.endpoint !== 'string' ||
      typeof parsed.keys?.p256dh !== 'string' ||
      typeof parsed.keys?.auth !== 'string'
    ) {
      return null
    }
    return { endpoint: parsed.endpoint, p256dh: parsed.keys.p256dh, auth: parsed.keys.auth }
  } catch {
    return null
  }
}

// Retires the registration when the provider says the token is gone.
export class PushDispatcher {
  constructor(private readonly options: PushDispatcherOptions) {}

  async sendOnce(delivery: PushDelivery): Promise<PushProviderOutcome> {
    const device = await this.options.devices.findById(delivery.registrationId)
    if (!device || device.dead) return { status: 'dead', reason: 'registration_unavailable' }
    let outcome: PushProviderOutcome
    if (device.platform === 'ios') {
      outcome = this.options.apns
        ? await this.options.apns.send(delivery, {
            token: device.token,
            apnsEnvironment: device.apnsEnvironment ?? 'production'
          })
        : { status: 'error', reason: 'apns_not_configured' }
    } else if (device.platform === 'web') {
      const subscription = parseWebPushDevice(device.token)
      outcome = !subscription
        ? { status: 'dead', reason: 'malformed_subscription' }
        : this.options.webPush
          ? await this.options.webPush.send(delivery, subscription)
          : { status: 'error', reason: 'webpush_not_configured' }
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
          event: 'topo_push_delivery_failed',
          platform: device.platform,
          status: outcome.status,
          reason: outcome.reason,
          host: fingerprintLogPrefix(delivery.hostFingerprint)
        })
      )
    }
    return outcome
  }
}
