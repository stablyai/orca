import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createPushHostKeypair } from '../host-auth/host-challenge-answering.test-fixture.js'
import {
  createPushServerHarness,
  IOS_TOKEN
} from './push-server-harness.test-fixture.js'

function badgePush(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    notificationSeq: 7,
    notificationEpoch: 'epoch-1',
    source: 'agent-task-complete',
    agentState: null,
    title: 'Orca',
    body: '',
    kind: 'badge',
    badge: 3,
    ...overrides
  }
}

describe('push gateway badge delivery', () => {
  let harness: Awaited<ReturnType<typeof createPushServerHarness>>

  beforeEach(async () => {
    harness = await createPushServerHarness()
  })

  afterEach(async () => {
    await harness.close()
  })

  it('queues a badge count and sends an APNs badge update', async () => {
    const hostToken = await harness.signIn(createPushHostKeypair(31))
    const registrationId = await harness.registerIos(hostToken)
    const response = await harness.post(
      '/v1/send',
      { v: 1, registrationIds: [registrationId], notification: badgePush() },
      hostToken
    )
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      results: [{ registrationId, status: 'queued' }]
    })

    await harness.flushDeliveries()
    expect(harness.apnsRequests).toHaveLength(1)
    const request = harness.apnsRequests[0]!
    expect(request.path).toBe(`/3/device/${IOS_TOKEN}`)
    expect(request.headers['apns-push-type']).toBe('alert')
    expect(request.headers['apns-priority']).toBe('10')
    const body = JSON.parse(request.body) as {
      aps: Record<string, unknown>
      orca: Record<string, unknown>
    }
    expect(body.aps).toEqual({ badge: 3 })
    expect(body.orca.kind).toBe('badge')
  })

  it('rejects a badge push without a badge count', async () => {
    const hostToken = await harness.signIn(createPushHostKeypair(32))
    const registrationId = await harness.registerIos(hostToken)
    const response = await harness.post(
      '/v1/send',
      {
        v: 1,
        registrationIds: [registrationId],
        notification: badgePush({ badge: undefined })
      },
      hostToken
    )
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'invalid_request' })
  })

  it('keeps badge updates data-only for Android', async () => {
    const hostToken = await harness.signIn(createPushHostKeypair(33))
    const registrationId = await harness.registerAndroid(hostToken)
    const response = await harness.post(
      '/v1/send',
      { v: 1, registrationIds: [registrationId], notification: badgePush() },
      hostToken
    )
    expect(response.status).toBe(200)

    await harness.flushDeliveries()
    expect(harness.fcmRequests).toHaveLength(1)
    const body = JSON.parse(harness.fcmRequests[0]!.body) as {
      message: { data: Record<string, string> }
    }
    expect(body.message.data.kind).toBe('badge')
    expect(body.message.data.badge).toBe('3')
    expect(body.message.data.title).toBeUndefined()
    expect(body.message.data.message).toBeUndefined()
  })
})
