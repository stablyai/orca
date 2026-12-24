// An invite whose try failed is still good: a client that comes back while it rests, or while that
// try still holds it, hears 4429 (busy) and keeps it. 4401 stays the answer for an invite that is
// over or unknown, since clients throw a refused credential away.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RelayCredentialStore, hashCredential } from '../../relay/src/credentials/credential-store'
import type { ObjectStore } from '../src/object-store'
import { EDGE_URL, stubObjectGlobals } from './director-fixture'

vi.mock('cloudflare:workers', () => ({
  DurableObject: class {
    constructor(
      readonly ctx: unknown,
      readonly env: unknown
    ) {}
  }
}))
const { USER, setup } = await import('./host-control-fixture')

const DEVICE = 'teammate-device'
const SECOND = 1_000

type Edge = Awaited<ReturnType<typeof ownerOnEdge>>

async function ownerOnEdge() {
  const h = setup()
  const { assignmentEpoch } = (await h.relay.directorAssign({ userId: USER, relayHostId: h.key.relayHostId, cellUrl: EDGE_URL })) as { assignmentEpoch: number }
  const signIn = () => h.activate(assignmentEpoch)
  const control = await signIn()
  const credentials = new RelayCredentialStore((Reflect.get(h.relay, 'store') as ObjectStore).database)
  const { inviteToken } = await credentials.createInvite({ userId: USER, relayHostId: h.key.relayHostId }, DEVICE)
  let dials = 0
  const dial = async (token = inviteToken) => {
    const connId = `${h.key.relayHostId}.0.${String(++dials).padStart(22, '0')}`
    const answer = await h.relay.authorizePhone(connId, token)
    return { connId, answer, code: answer.ok ? 'admitted' : answer.code }
  }
  const invite = () => h.state.db.prepare('SELECT state, attempt_count FROM relay_invites WHERE token_hash = ?').get(hashCredential(inviteToken))
  return { h, signIn, control, credentials, inviteToken, dial, invite }
}

const elapse = (ms: number) => vi.setSystemTime(Date.now() + ms)

describe('an invite after a failed try', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    stubObjectGlobals()
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  // Each ends the first try as the relay does; `freeAfter` is when the invite may be tried again.
  const failures: [string, number, (edge: Edge) => Promise<void>][] = [
    ['the owner has no free place', 2 * SECOND, async ({ h, dial }) => {
      const full = Object.fromEntries(Array.from({ length: 32 }, (_, i) => [`${h.key.relayHostId}.${i % 8}.${String(i).padStart(22, 'f')}`, { phase: 'active', generation: 1, reservation: { credentialKind: 'resume' } }]))
      Reflect.set(h.relay, 'splice', () => ({ isAlive: async () => true }))
      const saveConns = Reflect.get(h.relay, 'saveConns') as (conns: unknown) => Promise<void>
      await saveConns.call(h.relay, full)
      expect((await dial()).code).toBe(4429)
      await saveConns.call(h.relay, {})
    }],
    ['the owner is away', 2 * SECOND, async ({ h, control, signIn, dial }) => {
      control.close(1006, '')
      await h.relay.webSocketClose(control as never, 1006, '')
      expect((await dial()).code).toBe(4404)
      await signIn()
    }],
    ['the owner does not attach in time', 2 * SECOND, async ({ h, dial }) => {
      const first = await dial()
      expect(first.code).toBe('admitted')
      elapse(10 * SECOND)
      await h.relay.spliceClosed(first.connId)
    }],
    // The lease runs out first, then the invite rests.
    ['the link drops before the credential is kept', 17 * SECOND, async ({ h, dial }) => {
      const first = await dial()
      const generation = first.answer.ok ? first.answer.generation : 0
      expect((await h.relay.confirmSplice(first.connId, generation)).ok).toBe(true)
      await h.relay.spliceClosed(first.connId)
    }]
  ]

  it.each(failures)('%s: 4429 until it is free, then admitted', async (_name, freeAfter, failFirstTry) => {
    const edge = await ownerOnEdge()
    await failFirstTry(edge)
    const failedAt = Date.now()
    while (Date.now() < failedAt + freeAfter) {
      expect((await edge.dial()).code).toBe(4429)
      elapse(SECOND / 2)
    }
    // Asking while it is busy never uses up a try.
    expect(edge.invite()).toMatchObject({ attempt_count: 1 })
    expect((await edge.dial()).code).toBe('admitted')
  })

  it('refuses with 4401 once its five tries are used, even while it would rest', async () => {
    const { h, dial, invite } = await ownerOnEdge()
    for (let attempt = 1; attempt <= 5; attempt++) {
      const { connId, code } = await dial()
      expect(code).toBe('admitted')
      // The fifth try is out: no later dial can be admitted, so waiting for it is pointless.
      expect((await dial()).code).toBe(attempt < 5 ? 4429 : 4401)
      await h.relay.spliceClosed(connId)
      expect((await dial()).code).toBe(attempt < 5 ? 4429 : 4401)
      elapse(2 * SECOND)
    }
    expect(invite()).toMatchObject({ state: 'invalidated', attempt_count: 5 })
  })

  it.each<[string, (edge: Edge) => Promise<unknown>]>([
    ['expired', async () => elapse(10 * 60 * SECOND)],
    ['revoked', ({ h, credentials }) => credentials.revoke({ userId: USER, relayHostId: h.key.relayHostId }, DEVICE)],
    ['replaced by a newer one', ({ h, credentials }) => credentials.createInvite({ userId: USER, relayHostId: h.key.relayHostId }, DEVICE)],
    ['spent', async ({ h, credentials, dial }) => {
      elapse(2 * SECOND)
      const { connId, answer } = await dial()
      const generation = answer.ok ? answer.generation : 0
      expect((await h.relay.confirmSplice(connId, generation)).ok).toBe(true)
      await credentials.installCredential({
        userId: USER,
        relayHostId: h.key.relayHostId,
        relayDeviceId: DEVICE,
        reqId: 'install-1',
        newResumeTokenHash: hashCredential('resume'),
        owningControlGeneration: generation,
        authorization: { mode: 'relay-basis', basisConnId: connId }
      })
    }]
  ])('refuses a resting invite with 4401 once it is %s', async (_name, end) => {
    const edge = await ownerOnEdge()
    const first = await edge.dial()
    await edge.h.relay.spliceClosed(first.connId)
    expect((await edge.dial()).code).toBe(4429)
    await end(edge)
    expect((await edge.dial()).code).toBe(4401)
  })

  it('refuses with 4401 once it expires while a try still holds it', async () => {
    const { dial, invite } = await ownerOnEdge()
    expect((await dial()).code).toBe('admitted')
    expect((await dial()).code).toBe(4429)
    elapse(10 * 60 * SECOND)
    expect(invite()).toMatchObject({ state: 'reserved', attempt_count: 1 })
    expect((await dial()).code).toBe(4401)
  })

  it('answers a wrong secret 4401 whatever the real invite is doing', async () => {
    const { h, inviteToken, dial } = await ownerOnEdge()
    const wrong = [`${inviteToken.slice(0, -1)}${inviteToken.endsWith('A') ? 'B' : 'A'}`, hashCredential(inviteToken)]
    const askAll = async () => Promise.all(wrong.map(async (token) => (await dial(token)).code))
    expect(await askAll()).toEqual([4401, 4401])
    const first = await dial()
    expect(await askAll()).toEqual([4401, 4401])
    await h.relay.spliceClosed(first.connId)
    expect(await askAll()).toEqual([4401, 4401])
  })
})
