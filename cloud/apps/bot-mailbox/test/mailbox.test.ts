import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { start } from '../examples/client.js'
import { authenticate, invite, redeem, revoke, revokeInvite } from '../src/enrollment.js'
import { send } from '../src/mailbox.js'
import { envelope } from '../src/protocol.js'
import { config } from '../src/server.js'
import { dataFile, day, pruneDeliveriesSql, prunePublicationsSql, Store } from '../src/store.js'
import type { Envelope, Message, Receipt } from '../src/types.js'

let now = 1800000000000
let store: Store
let app: Awaited<ReturnType<typeof start>>
const limits = { maxHops: 4, maxVisits: 2 }
async function setup(file = ':memory:', options = limits) {
  store = new Store(file, () => now)
  app = await start(store, options)
}
afterEach(async () => {
  if (app?.server.listening) await app.close()
})

type Peer = { pub: string; deviceId: string; token: string }
function question(a: Peer, b: Peer, messageId = 'q'): Envelope {
  return {
    v: 1,
    messageId,
    rootChainId: messageId,
    conversationId: 'thread',
    kind: 'question',
    sourcePublicationId: a.pub,
    targetPublicationId: b.pub,
    subject: '',
    body: 'hello'
  }
}
function child(parent: Envelope, target: Peer, messageId: string): Envelope {
  return {
    ...parent,
    kind: 'question',
    messageId,
    sourcePublicationId: parent.targetPublicationId,
    targetPublicationId: target.pub,
    parentMessageId: parent.messageId,
    replyTo: undefined
  }
}
const post = (a: Peer, m: Envelope) => app.call<Receipt>('messages', a.token, m)
const poll = (a: Peer) =>
  app.call<{ messages: Message[]; stoppedChains: { rootChainId: string }[] }>('inbox', a.token)
const status = (a: Peer, id = 'q') => app.call<{ status: string }>('messages/' + id, a.token)
async function denied(a: Peer, m: unknown, code: number) {
  expect((await app.request('messages', a.token, m)).status).toBe(code)
}

test('single redemption survives races, revocation, expiration and persisted failure throttling', async () => {
  await setup()
  const enroll = (code: string) =>
    app.request('enroll', undefined, { invite: code, deviceName: 'peer' })
  const issued = invite(store, ['publish'])
  const race = await Promise.all([enroll(issued.invite), enroll(issued.invite)])
  expect(race.map((r) => r.status).sort()).toEqual([200, 403])
  const token = ((await race.find((r) => r.ok)!.json()) as { token: string }).token
  expect(
    store.get('SELECT 1 FROM devices WHERE spaceId=:space AND tokenHash=?', token)
  ).toBeUndefined()
  expect(
    store.get('SELECT 1 FROM invites WHERE spaceId=:space AND hash=?', issued.invite)
  ).toBeUndefined()
  const revoked = invite(store, ['send'])
  revokeInvite(store, revoked.inviteId)
  expect((await enroll(revoked.invite)).status).toBe(403)
  const stale = invite(store, ['send'])
  now += 600000
  expect((await enroll(stale.invite)).status).toBe(403)
  for (let i = 0; i < 9; i++) expect((await enroll('wrong')).status).toBe(403)
  const valid = invite(store, ['receive'])
  expect((await enroll(valid.invite)).status).toBe(429)
  now += 60000
  expect((await enroll(valid.invite)).status).toBe(200)
})

test('space, ownership, grants, directory policy and generation changes isolate publications', async () => {
  await setup()
  const a = await app.join('A')
  const b = await app.join('B', [a.pub])
  const c = await app.join('C')
  const d = await app.join('D', [], ['publish'])
  const read = redeem(store, { invite: invite(store, ['receive']).invite, deviceName: 'read' })
  expect(
    (await app.request('publications', read.token, { generation: 1, publications: [] })).status
  ).toBe(403)
  expect((await app.request('inbox', d.token)).status).toBe(403)
  await denied(d, question(d, a), 403)
  await denied(a, question(a, d), 403)
  await denied(c, question(c, b), 403)
  await denied(c, question(a, b), 403)
  await denied(a, question(a, a), 400)
  const visible = await app.call<{ publications: { publicationId: string }[] }>(
    'directory',
    c.token
  )
  expect(visible.publications.map((p) => p.publicationId)).not.toContain(b.pub)
  const foreign = new Store(':memory:')
  try {
    const peer = redeem(foreign, {
      invite: invite(foreign, ['send']).invite,
      deviceName: 'foreign'
    })
    expect((await app.request('directory', peer.token)).status).toBe(401)
    await denied(a, { ...question(a, b), spaceId: foreign.spaceId }, 400)
  } finally {
    foreign.db.close()
  }
  await post(a, question(a, b))
  const update = {
    generation: 2,
    publications: [{ localBotKey: 'bot', displayName: 'Reviewer', allowFrom: 'space' }]
  }
  const changed = await app.call<{ publications: { publicationId: string }[] }>(
    'publications',
    a.token,
    update
  )
  expect(changed.publications[0]!.publicationId).not.toBe(a.pub)
  expect((await app.request('publications', a.token, update)).status).toBe(409)
  expect((await poll(b)).messages).toEqual([])
  await denied(a, question(a, b, 'new'), 403)
  await denied(
    a,
    { ...question(a, b, 'new'), sourcePublicationId: changed.publications[0]!.publicationId },
    403
  )
  await post(b, question(b, c, 'before'))
  revoke(store, b.deviceId)
  expect((await poll(c)).messages).toEqual([])
  await denied(c, question(c, b, 'after'), 403)
  await denied(b, question(b, c, 'later'), 401)
})

test('server fields, extra capabilities and non-UTF8-sized payloads cannot enter the queue', async () => {
  await setup()
  const a = await app.join('A'),
    b = await app.join('B')
  const q = question(a, b)
  for (const extra of [
    { hop: 0 },
    { maxHops: 8 },
    { expiresAt: now + 1 },
    { attachments: [] },
    { url: 'https://example.org' },
    { rpc: 'run' },
    { command: 'run' },
    { targetPublicationId: [b.pub] },
    { body: '😀'.repeat(4097) },
    { body: '\ud800' }
  ]) {
    await denied(a, { ...q, ...extra }, 400)
  }
  expect((await poll(b)).messages).toEqual([])
  await post(a, { ...q, body: '😀'.repeat(4096) })
  expect((await poll(b)).messages).toHaveLength(1)
  for (const env of [
    { BOT_MAILBOX_LISTEN: '0.0.0.0:8080' },
    { BOT_MAILBOX_MAX_HOPS: '9' },
    { BOT_MAILBOX_MAX_VISITS_PER_BOT: '5' }
  ]) {
    expect(() => config(env)).toThrow()
  }
  expect(() => dataFile('')).toThrow()
})

test('explicit device grants support private replies across rotations without granting peers access', async () => {
  await setup()
  const a = await app.join('A', [])
  const b = await app.join('B', ['device:' + a.deviceId])
  const c = await app.join('C')
  const update = await app.call<{ publications: { publicationId: string }[] }>(
    'publications',
    a.token,
    {
      generation: 2,
      publications: [{ localBotKey: 'bot', displayName: 'A', allowFrom: [b.pub] }]
    }
  )
  a.pub = update.publications[0]!.publicationId
  const q = question(a, b)
  await post(a, q)
  await post(b, { ...child(q, a, 'answer'), kind: 'answer', replyTo: 'q' })
  expect((await poll(a)).messages[0]!.kind).toBe('answer')
  await denied(c, question(c, b, 'other'), 403)
})

test('restart preserves identity, deduplication and receiver-only ACK with payload erasure', async () => {
  const file = dataFile(mkdtempSync(join(tmpdir(), 'mailbox-test-')))
  await setup(file)
  const a = await app.join('A'),
    b = await app.join('B'),
    c = await app.join('C')
  const q = question(a, b),
    receipt = await post(a, q)
  const instance = store.instanceId
  await app.close()
  await setup(file)
  expect(store.instanceId).toBe(instance)
  expect(await post(a, q)).toEqual(receipt)
  expect((await poll(b)).messages).toEqual([{ ...q, ...receipt }])
  expect((await app.request('messages/q', c.token)).status).toBe(404)
  expect((await app.request('ack', a.token, { serverSeq: receipt.serverSeq })).status).toBe(404)
  for (let i = 0; i < 2; i++)
    expect(await app.call('ack', b.token, { serverSeq: receipt.serverSeq })).toEqual({
      status: 'acked'
    })
  expect(store.get('SELECT subject,body FROM deliveries WHERE spaceId=:space')).toEqual({
    subject: null,
    body: null
  })
  await denied(a, { ...q, subject: 'changed' }, 409)
  expect(await post(a, q)).toEqual(receipt)
  expect((await poll(b)).messages).toHaveLength(0)
  const other = await post(c, { ...question(c, b), rootChainId: 'other' })
  expect(other.serverSeq).not.toBe(receipt.serverSeq)
  expect((await app.request('messages/q', b.token)).status).toBe(409)
  expect((await status(b, 'q?sourceDeviceId=' + a.deviceId)).status).toBe('acked')
  now += day
  expect((await poll(b)).messages).toHaveLength(0)
  expect((await status(c)).status).toBe('expired')
  await denied(b, child(q, a, 'late'), 410)
  now += 5 * day
  store.maintain()
  expect(await post(a, q)).toEqual(receipt)
  now += day
  store.maintain()
  expect((await app.request('messages/q', a.token)).status).toBe(404)
})

test.each([
  [500, 1, 429],
  [256, 16384, 507]
])('queue preserves the oldest delivery at capacity %i', async (count, size, http) => {
  await setup()
  const a = await app.join('A'),
    b = await app.join('B')
  const device = authenticate(store, 'Bearer ' + a.token)
  const next = (i: number) => envelope({ ...question(a, b, 'm' + i), body: 'a'.repeat(size) })
  store.transaction(() => {
    for (let i = 0; i < count; i++) send(store, device, next(i), limits)
  })
  await denied(a, next(count), http)
  expect((await poll(b)).messages[0]!.messageId).toBe('m0')
  expect((await app.request('chains/m' + count, a.token)).status).toBe(404)
  const pending = question(b, a, 'pending')
  await post(b, pending)
  const answer: Envelope = { ...child(pending, b, 'reply'), kind: 'answer', replyTo: 'pending' }
  await denied(a, answer, http)
  expect((await status(b, 'pending')).status).toBe('queued')
  await app.call('ack', b.token, { serverSeq: 1 })
  expect((await post(a, answer)).serverSeq).toBe(count + 2)
  expect((await status(b, 'pending')).status).toBe('answered')
})

test('parent ownership, visit count and hop budget are authoritative on every branch', async () => {
  await setup()
  const a = await app.join('A'),
    b = await app.join('B'),
    c = await app.join('C')
  const q = question(a, b)
  await post(a, q)
  const back = child(q, a, 'back')
  await denied(c, { ...back, sourcePublicationId: c.pub }, 403)
  await denied(b, { ...back, rootChainId: 'other' }, 403)
  await denied(b, { ...back, parentMessageId: 'unknown' }, 403)
  await denied(b, { ...back, hop: 0 }, 400)
  expect((await post(b, back)).hop).toBe(1)
  const q2 = child(back, b, 'q2'),
    back2 = child(q2, a, 'back2')
  expect((await post(a, q2)).hop).toBe(2)
  expect((await post(b, back2)).hop).toBe(3)
  expect(await (await app.request('messages', a.token, child(back2, b, 'loop'))).json()).toEqual({
    error: 'visit_limit'
  })
  const last = child(back2, c, 'last')
  expect((await post(a, last)).hop).toBe(4)
  expect(await (await app.request('messages', c.token, child(last, b, 'too_far'))).json()).toEqual({
    error: 'hop_limit'
  })
})

test('only the original target may resolve a question once, late ACK preserves the outcome', async () => {
  await setup()
  const a = await app.join('A'),
    b = await app.join('B'),
    c = await app.join('C')
  const q = question(a, b)
  const receipt = await post(a, q)
  const answer: Envelope = { ...child(q, a, 'answer'), kind: 'answer', replyTo: q.messageId }
  await denied(b, { ...answer, targetPublicationId: c.pub }, 403)
  await denied(c, { ...answer, sourcePublicationId: c.pub }, 403)
  await denied(b, { ...answer, replyTo: 'other' }, 403)
  await post(b, answer)
  await denied(b, { ...answer, messageId: 'decline', kind: 'decline' }, 409)
  expect(await app.call('ack', b.token, { serverSeq: receipt.serverSeq })).toEqual({
    status: 'answered'
  })
  expect((await status(a)).status).toBe('answered')
  expect((await poll(a)).messages).toHaveLength(1)
})

test('stop propagates to participants only, preserving scoped history and ACK state', async () => {
  await setup()
  const a = await app.join('A'),
    b = await app.join('B'),
    c = await app.join('C'),
    d = await app.join('D')
  const q = question(a, b),
    next = child(q, c, 'next')
  const first = await post(a, q)
  await app.call('ack', b.token, { serverSeq: first.serverSeq })
  await post(b, next)
  expect((await app.request('chains/q', d.token)).status).toBe(404)
  expect((await app.request('chains/q/stop', d.token, {})).status).toBe(404)
  const stopped = await app.call('chains/q/stop', c.token, {})
  expect(await app.call('chains/q/stop', a.token, {})).toEqual(stopped)
  await denied(b, child(q, a, 'after'), 409)
  expect((await status(a)).status).toBe('acked')
  expect((await status(b, 'next')).status).toBe('chain_stopped')
  const state = await app.call<{ messages: unknown[]; messageCount: number }>('chains/q', a.token)
  expect(state.messages).toHaveLength(1)
  expect(state.messageCount).toBe(2)
  expect(JSON.stringify(state)).not.toContain(c.deviceId)
  expect((await poll(c)).messages).toEqual([])
  expect((await poll(a)).stoppedChains[0]!.rootChainId).toBe('q')
  expect((await poll(d)).stoppedChains).toEqual([])
})

test('a waiting recipient observes committed mail and the stop cursor skips seen cancellations', async () => {
  await setup()
  const a = await app.join('A'),
    b = await app.join('B')
  const pending = app.call<{ messages: Message[] }>('inbox?wait=30', b.token)
  await vi.waitFor(() => expect(app.pending()).toBe(1))
  const receipt = await post(a, question(a, b))
  expect((await pending).messages[0]!.serverSeq).toBe(receipt.serverSeq)
  await app.call('chains/q/stop', a.token, {})
  const result = await app.call<{ stoppedChains: { stopSeq: number }[] }>('inbox', b.token)
  const cursor = result.stoppedChains[0]!.stopSeq
  const seen = await app.call<{ stoppedChains: unknown[] }>('inbox?afterStopSeq=' + cursor, b.token)
  expect(seen.stoppedChains).toEqual([])
})

test('long polls release disconnected clients and reauthenticate after local revocation', async () => {
  const file = dataFile(mkdtempSync(join(tmpdir(), 'mailbox-poll-')))
  await setup(file)
  const b = await app.join('B')
  const controller = new AbortController()
  const pending = app.request('inbox?wait=30', b.token, undefined, controller.signal)
  await vi.waitFor(() => expect(app.pending()).toBe(1))
  controller.abort()
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  await vi.waitFor(() => expect(app.pending()).toBe(0))
  const next = app.request('inbox?wait=30', b.token)
  await vi.waitFor(() => expect(app.pending()).toBe(1))
  const admin = new Store(file)
  try {
    revoke(admin, b.deviceId)
  } finally {
    admin.db.close()
  }
  expect((await next).status).toBe(401)
  expect(app.pending()).toBe(0)
})

test('retention deletes only fully expired chains using the chain-expiry index without quadratic scans', async () => {
  await setup()
  const cutoff = now - 7 * day
  const expiredAt = cutoff + day - 1000
  const retainedAt = cutoff + day + 1000
  const count = 4000
  const insertChain = store.db.prepare(
    'INSERT INTO chains(spaceId,rootChainId,maxHops,createdAt) VALUES (?,?,4,?)'
  )
  const insertDelivery = store.db.prepare(
    `INSERT INTO deliveries(spaceId,sourceDeviceId,messageId,targetDeviceId,rootChainId,
    parentMessageId,conversationId,replyTo,kind,sourcePublicationId,targetPublicationId,
    subject,body,bytes,fingerprint,serverSeq,hop,expiresAt,status)
    VALUES (?,?,?,?,?,NULL,'c',NULL,'question','p1','p2',NULL,NULL,0,'f',?,0,?,'acked')`
  )
  store.transaction(() => {
    for (let i = 0; i < count; i++) {
      insertChain.run(store.spaceId, 'old-' + i, cutoff - 1000)
      insertDelivery.run(store.spaceId, 'd1', 'old-' + i, 'd2', 'old-' + i, i + 1, expiredAt)
      insertChain.run(store.spaceId, 'new-' + i, cutoff + 1000)
      insertDelivery.run(
        store.spaceId,
        'd1',
        'new-' + i,
        'd2',
        'new-' + i,
        count + i + 1,
        retainedAt
      )
    }
    insertChain.run(store.spaceId, 'mixed', cutoff - 1000)
    insertDelivery.run(store.spaceId, 'd1', 'mixed-old', 'd2', 'mixed', count * 2 + 1, expiredAt)
    insertDelivery.run(store.spaceId, 'd1', 'mixed-new', 'd2', 'mixed', count * 2 + 2, retainedAt)
  })
  const plan = store.all<{ detail: string }>(
    'EXPLAIN QUERY PLAN ' + pruneDeliveriesSql,
    cutoff + day,
    cutoff + day
  )
  expect(
    plan.some((row) =>
      row.detail.includes(
        'COVERING INDEX deliveries_chain_expiry (spaceId=? AND rootChainId=? AND expiresAt>?)'
      )
    )
  ).toBe(true)
  const start = performance.now()
  store.maintain()
  const elapsedMs = performance.now() - start
  expect(elapsedMs).toBeLessThan(500)
  expect(
    store.get<{ n: number }>('SELECT count(*) AS n FROM deliveries WHERE spaceId=:space')!.n
  ).toBe(count + 2)
  expect(
    store
      .all<{ messageId: string }>(
        `SELECT messageId FROM deliveries WHERE spaceId=:space AND rootChainId='mixed' ORDER BY messageId`
      )
      .map((row) => row.messageId)
  ).toEqual(['mixed-new', 'mixed-old'])
  expect(
    store.get<{ n: number }>(
      `SELECT count(*) AS n FROM chains WHERE spaceId=:space AND rootChainId='mixed'`
    )!.n
  ).toBe(1)
  expect(
    store.get<{ n: number }>(
      `SELECT count(*) AS n FROM chains WHERE spaceId=:space AND rootChainId LIKE 'old-%'`
    )!.n
  ).toBe(0)
})

test('maintenance prunes unreferenced inactive publications while preserving active and delivery-referenced rows', async () => {
  await setup()
  const a = await app.join('A')
  const b = await app.join('B', ['device:' + a.deviceId])
  const rotate = async (peer: Peer, generation: number, allowFrom: string[] | 'space' = 'space') =>
    (
      await app.call<{ publications: { publicationId: string }[] }>('publications', peer.token, {
        generation,
        publications: [{ localBotKey: 'bot', displayName: 'Bot', allowFrom }]
      })
    ).publications[0]!.publicationId
  await post(a, question(a, b, 'keep-ref'))
  const a2 = await rotate(a, 2)
  const a3 = await rotate(a, 3)
  const a4 = await rotate(a, 4)
  const b2 = await rotate(b, 2)
  const b3 = await rotate(b, 3)
  const plan = store.all<{ detail: string }>('EXPLAIN QUERY PLAN ' + prunePublicationsSql)
  expect(plan.some((row) => row.detail.includes('inactive_pubs'))).toBe(true)
  expect(plan.some((row) => row.detail.includes('delivery_source_pub'))).toBe(true)
  expect(plan.some((row) => row.detail.includes('delivery_target_pub'))).toBe(true)
  store.maintain()
  const ids = () =>
    store
      .all<{ publicationId: string }>(
        'SELECT publicationId FROM publications WHERE spaceId=:space ORDER BY publicationId'
      )
      .map((row) => row.publicationId)
  expect(ids()).toEqual([a.pub, a4, b.pub, b3].sort())
  expect(ids()).not.toContain(a2)
  expect(ids()).not.toContain(a3)
  expect(ids()).not.toContain(b2)
  now += 8 * day
  store.maintain()
  expect(ids()).toEqual([a4, b3].sort())
})
