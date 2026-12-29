import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LATE_CLAIM_MS } from '../delivery/durable-push-worker.js'
import { HostTurnsFull } from '../delivery/host-turns.js'
import { createPushHostKeypair } from '../host-auth/host-challenge-answering.test-fixture.js'
import { createPushServerHarness, notification } from './push-server-harness.test-fixture.js'

describe('push gateway send route', () => {
  let harness: Awaited<ReturnType<typeof createPushServerHarness>>

  beforeEach(async () => {
    harness = await createPushServerHarness()
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    await harness.close()
  })

  it('counts deliveries that waited too long to be picked up', async () => {
    const token = await harness.signIn(createPushHostKeypair(27))
    const registrationId = await harness.registerAndroid(token)
    let seq = 0
    const send = async (notificationId: string) => {
      const alert = notification({ notificationId, notificationSeq: ++seq })
      const body = { v: 1, registrationIds: [registrationId], notification: alert }
      await harness.post('/v1/send', body, token)
    }
    harness.setFcmResponse({ status: 200, body: '{}' })
    await send('on-time')
    harness.advanceClock(LATE_CLAIM_MS)
    await harness.server.worker.runDue()
    expect(harness.fcmRequests[0]?.body).toContain('Waiting on your answer')
    expect(harness.server.observability.consume()).toMatchObject({
      delivery_sent: 1,
      delivery_late: 0
    })
    await send('late')
    harness.advanceClock(LATE_CLAIM_MS + 1)
    await harness.server.worker.runDue()
    expect(harness.server.observability.consume()).toMatchObject({
      delivery_sent: 1,
      delivery_late: 1
    })
  })

  it('tells a host whose line is full to retry, and accepts the retry', async () => {
    const sessionToken = await harness.signIn(createPushHostKeypair(22))
    const registrationId = await harness.registerAndroid(sessionToken)
    const send = () =>
      harness.post(
        '/v1/send',
        { v: 1, registrationIds: [registrationId], notification: notification() },
        sessionToken
      )
    vi.spyOn(harness.server.deliveryStore, 'accept').mockRejectedValueOnce(new HostTurnsFull())
    const refused = await send()
    expect(refused.status).toBe(503)
    expect(refused.headers.get('retry-after')).toBe('1')
    expect(await refused.json()).toEqual({ error: 'busy' })
    expect(await (await send()).json()).toEqual({
      results: [{ registrationId, status: 'queued' }]
    })
  })
})
