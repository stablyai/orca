import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createPushHostKeypair } from '../host-auth/host-challenge-answering.test-fixture.js'
import { createPushServerHarness } from './push-server-harness.test-fixture.js'

describe('push gateway authentication and device routes', () => {
  let harness: Awaited<ReturnType<typeof createPushServerHarness>>

  beforeEach(async () => {
    harness = await createPushServerHarness()
  })

  afterEach(async () => {
    await harness.close()
  })

  it('lets only the owning host delete a registration', async () => {
    const ownerToken = await harness.signIn(createPushHostKeypair(14))
    const intruderToken = await harness.signIn(createPushHostKeypair(15))
    const registrationId = await harness.registerAndroid(ownerToken)

    const forbidden = await harness.authorized(
      `/v1/devices/${registrationId}`,
      { method: 'DELETE' },
      intruderToken
    )
    expect(forbidden.status).toBe(404)
    expect(await forbidden.json()).toEqual({ error: 'not_found' })
    expect(await harness.server.devices.findById(registrationId)).not.toBeNull()
  })

  it('admits a recently verified host while unknown bearers fill the lookup queue', async () => {
    const token = await harness.signIn(createPushHostKeypair(16))
    expect((await listDevices(token, '10.0.0.1')).status).toBe(200)
    const query = harness.database.query.bind(harness.database)
    let release!: () => void
    const stalled = new Promise<void>((resolve) => (release = resolve))
    harness.database.query = async (sql, params) => {
      if (sql.includes('FROM push_sessions')) {
        await stalled
      }
      return await query(sql, params)
    }

    const flood = Array.from({ length: 36 }, (_, index) =>
      listDevices(`unknown-${index}`, `10.0.1.${index}`)
    )
    try {
      expect((await listDevices('unknown-overflow', '10.0.2.1')).status).toBe(503)
      expect((await listDevices(token, '10.0.0.1')).status).toBe(200)
    } finally {
      release()
    }
    expect(new Set((await Promise.all(flood)).map((response) => response.status))).toEqual(
      new Set([401])
    )
  })

  it('still refuses a recently verified host from an IP that is guessing bearers', async () => {
    const token = await harness.signIn(createPushHostKeypair(17))
    expect((await listDevices(token, '10.0.0.1')).status).toBe(200)
    for (let guess = 0; guess < 30; guess++) {
      expect((await listDevices(`guess-${guess}`, '10.0.0.1')).status).toBe(401)
    }
    expect((await listDevices(token, '10.0.0.1')).status).toBe(429)
    expect((await listDevices(token, '10.0.0.2')).status).toBe(200)
  })

  async function listDevices(token: string, ip: string): Promise<Response> {
    return await harness.authorized('/v1/devices', { headers: { 'x-forwarded-for': ip } }, token)
  }
})
