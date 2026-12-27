import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
