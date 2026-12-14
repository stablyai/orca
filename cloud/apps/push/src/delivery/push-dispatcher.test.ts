import { describe, expect, it } from 'vitest'
import { PushDispatcher } from './push-dispatcher.js'
import type { PushDeviceRegistration } from '../devices/device-registry-store.js'
import type { PushDelivery } from './push-delivery-message.js'
import type { WebPushDevice } from '../providers/webpush/web-push-client.js'

const DELIVERY: PushDelivery = {
  expiresAt: Date.now() + 60_000,
  registrationId: 'reg-1',
  hostFingerprint: 'host-1',
  title: 'Title',
  body: 'Body',
  collapseId: 'collapse-1',
  topo: {
    hostFingerprint: 'host-1',
    notificationSeq: 1,
    notificationEpoch: 'epoch-1',
    source: 'agent-task-complete',
    agentState: null
  }
}

function devicesWith(device: PushDeviceRegistration) {
  const dead: PushDeviceRegistration[] = []
  return {
    findById: async () => device,
    markDead: async (observed: PushDeviceRegistration) => {
      dead.push(observed)
    },
    deadRegistrations: dead
  }
}

describe('PushDispatcher web push routing', () => {
  it('sends through the webPush client when the device is a parseable subscription', async () => {
    const device: PushDeviceRegistration = {
      registrationId: 'reg-1',
      hostFingerprint: 'host-1',
      deviceId: 'device-1',
      platform: 'web',
      token: JSON.stringify({ endpoint: 'https://push.example/x', keys: { p256dh: 'p', auth: 'a' } }),
      dead: false
    }
    const devices = devicesWith(device)
    let sentWith: unknown
    const dispatcher = new PushDispatcher({
      devices: devices as never,
      webPush: {
        send: async (_delivery: PushDelivery, subscription: WebPushDevice) => {
          sentWith = subscription
          return { status: 'sent' }
        }
      } as never
    })
    const outcome = await dispatcher.sendOnce(DELIVERY)
    expect(outcome).toEqual({ status: 'sent' })
    expect(sentWith).toEqual({ endpoint: 'https://push.example/x', p256dh: 'p', auth: 'a' })
  })

  it('retires the device when the stored token is not a valid subscription', async () => {
    const device: PushDeviceRegistration = {
      registrationId: 'reg-1',
      hostFingerprint: 'host-1',
      deviceId: 'device-1',
      platform: 'web',
      token: 'not-json',
      dead: false
    }
    const devices = devicesWith(device)
    const dispatcher = new PushDispatcher({ devices: devices as never })
    const outcome = await dispatcher.sendOnce(DELIVERY)
    expect(outcome).toEqual({ status: 'dead', reason: 'malformed_subscription' })
    expect(devices.deadRegistrations).toHaveLength(1)
  })

  it('errors without retrying when no webPush provider is configured', async () => {
    const device: PushDeviceRegistration = {
      registrationId: 'reg-1',
      hostFingerprint: 'host-1',
      deviceId: 'device-1',
      platform: 'web',
      token: JSON.stringify({ endpoint: 'https://push.example/x', keys: { p256dh: 'p', auth: 'a' } }),
      dead: false
    }
    const devices = devicesWith(device)
    const dispatcher = new PushDispatcher({ devices: devices as never })
    const outcome = await dispatcher.sendOnce(DELIVERY)
    expect(outcome).toEqual({ status: 'error', reason: 'webpush_not_configured' })
  })
})
