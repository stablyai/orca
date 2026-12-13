import { describe, expect, it } from 'vitest'
import { WebPushClient } from './web-push-client.js'
import type { WebPushTransport } from './web-push-transport.js'

const CREDENTIALS = { publicKey: 'pub', privateKey: 'priv', subject: 'mailto:ops@topolabs.app' }
const DEVICE = { endpoint: 'https://push.example/abc', p256dh: 'p256dh', auth: 'auth' }
const DELIVERY = {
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
    source: 'agent-task-complete' as const,
    agentState: null
  }
}

function clientWith(transport: WebPushTransport): WebPushClient {
  return new WebPushClient({ credentials: CREDENTIALS, transport, now: () => Date.now() })
}

describe('WebPushClient', () => {
  it('reports sent on a 2xx response', async () => {
    const client = clientWith(async () => ({ statusCode: 201 }))
    await expect(client.send(DELIVERY, DEVICE)).resolves.toEqual({ status: 'sent' })
  })

  it('reports dead on 404/410, so the dispatcher retires the subscription', async () => {
    const client = clientWith(async () => ({ statusCode: 410 }))
    await expect(client.send(DELIVERY, DEVICE)).resolves.toEqual({
      status: 'dead',
      reason: 'http_410'
    })
  })

  it('reports a retryable error on 429/5xx', async () => {
    const client = clientWith(async () => ({ statusCode: 503 }))
    const outcome = await client.send(DELIVERY, DEVICE)
    expect(outcome.status).toBe('error')
    expect(outcome).toMatchObject({ retryable: true })
  })

  it('reports a transport failure as retryable', async () => {
    const client = clientWith(async () => {
      throw new Error('ECONNRESET')
    })
    const outcome = await client.send(DELIVERY, DEVICE)
    expect(outcome).toEqual({ status: 'error', reason: 'Error', retryable: true })
  })

  it('refuses to send an already-expired delivery', async () => {
    const client = clientWith(async () => ({ statusCode: 201 }))
    const expired = { ...DELIVERY, expiresAt: Date.now() - 1_000 }
    await expect(client.send(expired, DEVICE)).resolves.toEqual({
      status: 'error',
      reason: 'expired'
    })
  })
})
