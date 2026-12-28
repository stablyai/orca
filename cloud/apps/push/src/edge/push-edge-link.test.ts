import {
  EdgeHostOfferSchema,
  EdgeReceiptQuerySchema
} from '@orca-cloud/push-contract/edge-link-messages'
import { mintEdgeReceiptId } from '@orca-cloud/push-contract/edge-host-slot'
import {
  deriveEdgeLinkKeys,
  readEdgeSessionToken
} from '@orca-cloud/push-contract/edge-session-token'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PushEdgeLink } from './push-edge-link.js'
import { createPushHostKeypair } from '../host-auth/host-challenge-answering.test-fixture.js'
import {
  createPushServerHarness,
  FCM_TOKEN,
  notification
} from '../http/push-server-harness.test-fixture.js'

const SECRET = 'test-secret-test-secret-test-secret'
type Call = { path: string; body: Record<string, unknown> }

describe('push gateway with an edge', () => {
  let harness: Awaited<ReturnType<typeof createPushServerHarness>>
  let calls: Call[]
  let answers: Record<string, () => Response | Promise<Response>>
  const host = createPushHostKeypair(40)

  beforeEach(async () => {
    calls = []
    answers = {
      '/internal/hosts/offer': () => Response.json({ accepted: true }),
      '/internal/devices/put': () => Response.json({ ok: true }),
      '/internal/devices/delete': () => Response.json({ ok: true }),
      '/internal/receipts/covers': () => Response.json({ covered: true })
    }
    const { internalBearer } = await deriveEdgeLinkKeys(SECRET)
    harness = await createPushServerHarness({
      edge: { origin: 'https://edge.example.com', secret: SECRET },
      edgeFetch: async (input, init) => {
        const { pathname } = new URL(String(input))
        expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${internalBearer}`)
        calls.push({ path: pathname, body: JSON.parse(String(init?.body)) })
        return await answers[pathname]!()
      }
    })
  })
  afterEach(async () => {
    await harness.close()
  })

  const down = () => new Response('', { status: 500 })
  const internal = async (path: string, body: unknown, bearer?: string): Promise<Response> =>
    await harness.post(
      `/internal/${path}`,
      body,
      bearer ?? (await deriveEdgeLinkKeys(SECRET)).internalBearer
    )

  it('gives an accepted host an edge session, and offers its phones', async () => {
    answers['/internal/hosts/offer'] = () => Response.json({ accepted: false })
    const stored = await harness.signIn(host)
    const registrationId = await harness.registerAndroid(stored)
    expect(calls.map((call) => call.path)).toEqual(['/internal/hosts/offer'])

    answers['/internal/hosts/offer'] = () => Response.json({ accepted: true })
    const token = await harness.signIn(host)
    const offer = EdgeHostOfferSchema.parse(calls.at(-1)!.body)
    expect(offer.devices).toMatchObject([{ registrationId, platform: 'android', dead: false }])
    const session = await readEdgeSessionToken(
      (await deriveEdgeLinkKeys(SECRET)).session,
      token,
      harness.now()
    )
    expect(session).toMatchObject({ ok: true, hostFingerprint: offer.hostFingerprint })
    // The gateway still answers for the host's phones, and still honors the older session.
    for (const bearer of [token, stored]) {
      const listed = await harness.authorized('/v1/devices', {}, bearer)
      expect(await listed.json()).toMatchObject({ devices: [{ registrationId }] })
    }
  })

  it('offers a phone its provider refused as dead', async () => {
    const token = await harness.signIn(host)
    const registrationId = await harness.registerAndroid(token)
    await harness.server.devices.markDead((await harness.server.devices.findById(registrationId))!)
    await harness.signIn(host)
    expect(calls.at(-1)!.body.devices).toMatchObject([{ registrationId, dead: true }])
  })

  it('serves the host itself while the edge is down, and stops asking for a while', async () => {
    answers['/internal/hosts/offer'] = down
    const token = await harness.signIn(host)
    expect(token.startsWith('edge')).toBe(false)
    const registrationId = await harness.registerAndroid(token)
    const sent = await harness.post(
      '/v1/send',
      { v: 1, registrationIds: [registrationId], notification: notification() },
      token
    )
    expect(await sent.json()).toMatchObject({ results: [{ status: 'queued' }] })
    await harness.signIn(host)
    expect(calls).toHaveLength(1)
    answers['/internal/hosts/offer'] = () => Response.json({ accepted: true })
    harness.advanceClock(10_001)
    expect((await harness.signIn(host)).startsWith('edge')).toBe(true)
  })

  it('refuses an edge session that expired or was changed', async () => {
    const token = await harness.signIn(host)
    const changed = `${token.slice(0, 30)}${token[30] === 'A' ? 'B' : 'A'}${token.slice(31)}`
    expect((await harness.authorized('/v1/devices', {}, changed)).status).toBe(401)
    harness.advanceClock(24 * 3_600_000 + 1000)
    const expired = await harness.authorized('/v1/devices', {}, token)
    expect([expired.status, await expired.json()]).toEqual([401, { error: 'session_expired' }])
  })

  it('passes phone changes to the edge, and signs the host out when it cannot', async () => {
    const token = await harness.signIn(host)
    const registrationId = await harness.registerAndroid(token)
    expect(calls.at(-1)).toMatchObject({
      path: '/internal/devices/put',
      body: { device: { registrationId, dead: false } }
    })
    const path = `/v1/devices/${registrationId}`
    const remove = async (bearer: string) =>
      (await harness.authorized(path, { method: 'DELETE' }, bearer)).status

    answers['/internal/devices/delete'] = down
    expect(await remove(token)).toBe(401)
    expect(await harness.server.devices.findById(registrationId)).not.toBeNull()
    // Signing in again leaves the edge, and the same request then works without it.
    const stored = await harness.signIn(host)
    expect(stored.startsWith('edge')).toBe(false)
    expect(await remove(stored)).toBe(204)
    expect(calls.at(-1)).toMatchObject({ path: '/internal/devices/delete' })

    harness.advanceClock(10_001)
    const again = await harness.signIn(host)
    expect(again.startsWith('edge')).toBe(true)
    answers['/internal/devices/put'] = down
    const second = { v: 1, deviceId: 'device-2', platform: 'android', token: `${FCM_TOKEN}2` }
    expect((await harness.post('/v1/devices', second, again)).status).toBe(401)
    expect((await harness.post('/v1/devices', second, await harness.signIn(host))).status).toBe(200)
  })

  it('asks the edge about a receipt the edge issued, and sends when it cannot answer', async () => {
    answers['/internal/hosts/offer'] = () => Response.json({ accepted: false })
    const token = await harness.signIn(host)
    const registrationId = await harness.registerAndroid(token)
    const receipt = mintEdgeReceiptId('AAAAAAAAAAAAAAAA')
    const send = async (seq: number) => {
      await harness.server.app.request('/v1/send', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          'x-orca-push-receipts': receipt
        },
        body: JSON.stringify({
          v: 1,
          registrationIds: [registrationId],
          notification: notification({ notificationId: `note-${seq}`, notificationSeq: seq })
        })
      })
      await harness.flushDeliveries()
    }
    await send(1)
    expect(EdgeReceiptQuerySchema.parse(calls.at(-1)!.body).receiptId).toBe(receipt)
    expect(harness.fcmRequests).toHaveLength(0)
    answers['/internal/receipts/covers'] = down
    await send(2)
    expect(harness.fcmRequests).toHaveLength(1)
  })

  it(
    'still hands out the Apple token while Google fails or hangs',
    { timeout: 15_000 },
    async () => {
      const outages = [
        () => Promise.reject(new Error('google_down')),
        () => new Promise<never>(() => {})
      ]
      for (const outage of outages) {
        harness.setFcmTokenGrant(outage)
        const tokens = await internal('provider-tokens', {})
        expect(await tokens.json()).toMatchObject({ apns: { issuedAt: harness.now() }, fcm: null })
      }
    }
  )

  it('hands provider tokens and receipt answers only to the edge', async () => {
    for (const bearer of ['wrong', await harness.signIn(host)]) {
      expect((await internal('provider-tokens', {}, bearer)).status).toBe(404)
    }
    const tokens = await internal('provider-tokens', {})
    expect(await tokens.json()).toMatchObject({
      apns: { token: expect.stringMatching(/^[^.]+\.[^.]+\.[^.]+$/), issuedAt: harness.now() },
      fcm: { token: 'send-only-token' }
    })
    const query = { receiptId: crypto.randomUUID(), recipient: 'a'.repeat(64), silent: false }
    expect(await (await internal('receipts/covers', query)).json()).toEqual({ covered: false })
    expect((await internal('receipts/covers', {})).status).toBe(400)
    await internal('counters', { send_queued: 5, delivery_sent: 4, unknown: 1 })
    expect(harness.server.observability.consume()).toMatchObject({
      send_queued: 5,
      delivery_sent: 4,
      edge_queued: 5,
      edge_sent: 4,
      edge_late: 0
    })
    await internal('provider-tokens', { rejected: 'fcm' })
    expect(harness.fcmTokenRequests).toEqual([{ forceRefresh: false }, { forceRefresh: true }])
  })
})

// Key derivation is real work the fake clock knows nothing of, so time moves until the call is done.
async function settled(work: Promise<void>): Promise<void> {
  let done = false
  void work.then(() => (done = true))
  while (!done) {
    await vi.advanceTimersByTimeAsync(10_000)
    await new Promise((resolve) => setImmediate(resolve))
  }
}

it('keeps telling the edge of a delete until it hears, or no alert can be left', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    let calls = 0
    let downFor = 3
    const link = new PushEdgeLink(
      { origin: 'https://edge.example.com', secret: SECRET },
      {
        fetchImpl: async () =>
          ++calls > downFor ? Response.json({}) : Response.json({}, { status: 503 })
      }
    )
    const deleted = link.deleteDeviceEventually('AAAAAAAAAAAAAAAA', 'phone')
    await settled(deleted)
    expect(calls).toBe(4)
    downFor = Infinity
    const abandoned = link.deleteDeviceEventually('AAAAAAAAAAAAAAAA', 'phone')
    await settled(abandoned)
    expect(calls).toBe(4 + 31)
  } finally {
    vi.useRealTimers()
  }
})

it('has no internal routes without an edge', async () => {
  const plain = await createPushServerHarness()
  expect((await plain.post('/internal/provider-tokens', {}, 'anything')).status).toBe(404)
  await plain.close()
})
