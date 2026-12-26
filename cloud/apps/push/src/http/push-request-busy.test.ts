import { createServer, type AddressInfo } from 'node:net'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { openPushDatabase } from '../database/push-database.js'
import {
  openPushRequestDatabases,
  PushDatabaseBusyError,
  REQUEST_CONNECTION_WAIT_MS,
  REQUEST_WAITERS_PER_CONNECTION
} from '../database/push-request-database.js'
import { createPushHostKeypair } from '../host-auth/host-challenge-answering.test-fixture.js'
import {
  createPushServerHarness,
  FCM_TOKEN,
  notification
} from './push-server-harness.test-fixture.js'

// The harness pool is 10, of which requests may hold 6.
const REQUEST_CONNECTIONS = 6
const POOL_TIMEOUT = 'timeout exceeded when trying to connect'

let harness: Awaited<ReturnType<typeof createPushServerHarness>>
let token: string

beforeEach(async () => {
  harness = await createPushServerHarness()
  token = await harness.signIn(createPushHostKeypair(31))
  await listDevices()
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
})

afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  await harness.close()
})

const listDevices = () => harness.authorized('/v1/devices', {}, token)

async function expectBusy(response: Response): Promise<void> {
  expect(response.status).toBe(503)
  expect(response.headers.get('retry-after')).toBe('1')
  expect(await response.json()).toEqual({ error: 'busy' })
}

async function expectInternal(response: Response): Promise<void> {
  expect(response.status).toBe(500)
  expect(await response.json()).toEqual({ error: 'internal' })
}

// Holds the device lists of `count` requests: 6 on connections, the rest queued.
async function stallRequests(count: number) {
  const query = harness.database.query.bind(harness.database)
  const released = Promise.withResolvers<void>()
  let started = 0
  vi.spyOn(harness.database, 'query').mockImplementation(async (sql, params) => {
    if (sql.includes('FROM push_devices')) {
      started++
      await released.promise
    }
    return await query(sql, params)
  })
  const responses = Array.from({ length: count }, listDevices)
  await vi.waitFor(() => expect(started).toBe(REQUEST_CONNECTIONS))
  return { responses, release: () => released.resolve() }
}

const register = () =>
  harness.post('/v1/devices', { v: 1, deviceId: 'd', platform: 'android', token: FCM_TOKEN }, token)

const send = (registrationIds: string[]) =>
  harness.post('/v1/send', { v: 1, registrationIds, notification: notification() }, token)

it('refuses requests past the queue bound without touching the database, and stays ready', async () => {
  const queued = REQUEST_CONNECTIONS * REQUEST_WAITERS_PER_CONNECTION
  const stalled = await stallRequests(REQUEST_CONNECTIONS + queued)
  const query = vi.mocked(harness.database.query)
  const transaction = vi.spyOn(harness.database, 'transaction')
  query.mockClear()
  await expectBusy(await listDevices())
  await expectBusy(await register())
  expect((await harness.server.app.request('/health')).status).toBe(200)
  expect(query).not.toHaveBeenCalled()
  expect(transaction).not.toHaveBeenCalled()
  expect((await harness.server.app.request('/ready')).status).toBe(200)
  stalled.release()
  const statuses = (await Promise.all(stalled.responses)).map((response) => response.status)
  expect(new Set(statuses)).toEqual(new Set([200]))
  expect(harness.server.observability.consume()).toMatchObject({
    request_busy: 2,
    request_error: 0
  })
})

it('refuses a request that queued for the whole connection wait, and never runs it later', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const stalled = await stallRequests(REQUEST_CONNECTIONS)
  const registering = register()
  await new Promise<void>((resolve) => setImmediate(resolve))
  await vi.advanceTimersByTimeAsync(REQUEST_CONNECTION_WAIT_MS)
  await expectBusy(await registering)
  stalled.release()
  await Promise.all(stalled.responses)
  expect(await harness.database.query('SELECT device_id FROM push_devices')).toEqual([])
})

it('answers busy when the pool times out, and 500 for every other database error', async () => {
  const query = vi.spyOn(harness.database, 'query')
  query.mockRejectedValueOnce(new Error(POOL_TIMEOUT))
  await expectBusy(await listDevices())
  const failures = [
    new Error('Connection terminated unexpectedly'),
    Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' }),
    Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })
  ]
  for (const failure of failures) {
    query.mockRejectedValueOnce(failure)
    await expectInternal(await listDevices())
  }
})

it('answers a send busy only while no recipient can have been saved', async () => {
  const phones = [
    await harness.registerAndroid(token, 'phone-a'),
    await harness.registerAndroid(token, 'phone-b')
  ]
  const transaction = harness.database.transaction.bind(harness.database)
  const accepting = vi.spyOn(harness.database, 'transaction')
  accepting.mockRejectedValueOnce(new Error(POOL_TIMEOUT))
  await expectBusy(await send(phones))
  expect(await harness.server.deliveryStore.pendingCount(phones[0]!)).toBe(0)

  accepting.mockImplementationOnce(transaction).mockRejectedValueOnce(new Error(POOL_TIMEOUT))
  await expectInternal(await send(phones))
  expect(await harness.server.deliveryStore.pendingCount(phones[0]!)).toBe(1)

  const retried = (await (await send(phones)).json()) as { results: { status: string }[] }
  expect(retried.results.map((result) => result.status)).toEqual(['queued', 'queued'])
  expect(await harness.server.deliveryStore.pendingCount(phones[0]!)).toBe(1)
})

it('does not answer busy once a sign-in has consumed its challenge', async () => {
  const keypair = createPushHostKeypair(32)
  const challenge = await harness.issueChallenge(keypair)
  const signIn = {
    v: 1,
    challengeId: challenge.challengeId,
    proofB64: harness.answer(challenge, keypair)
  }
  const transaction = harness.database.transaction.bind(harness.database)
  vi.spyOn(harness.database, 'transaction')
    .mockImplementationOnce(transaction)
    .mockRejectedValueOnce(new Error(POOL_TIMEOUT))
  await expectInternal(await harness.post('/v1/host/session', signIn))
})

it('recognises both ways a real pool times out', async () => {
  // Reads without answering, so it still sees a timed-out client hang up.
  const silent = createServer((socket) => void socket.on('error', () => undefined).resume())
  await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve))
  const { port } = silent.address() as AddressInfo
  const database = await openPushDatabase({
    databaseUrl: `postgresql://push@127.0.0.1:${port}/push?sslmode=disable`,
    dataDir: '',
    poolMax: 1,
    readOnly: true
  })
  try {
    const { fresh } = openPushRequestDatabases(database, 2)
    // The first waits on a handshake that never answers; the second waits for the pool's only slot.
    const waits = await Promise.allSettled([fresh.query('SELECT 1'), fresh.query('SELECT 1')])
    for (const wait of waits) {
      expect(wait).toMatchObject({ status: 'rejected', reason: expect.any(PushDatabaseBusyError) })
    }
  } finally {
    await database.close()
    await new Promise((resolve) => silent.close(resolve))
  }
})
