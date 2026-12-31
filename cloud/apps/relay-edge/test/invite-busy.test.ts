// An invite whose try failed is still good: a client that comes back while it rests, or while that
// try still holds it, hears 4429 (busy) and keeps it. 4401 stays the answer for an invite that is
// over or unknown, since clients throw a refused credential away.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RelayCredentialStore, hashCredential } from '../../relay/src/credentials/credential-store'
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
  const { assignmentEpoch } = (await h.relay.directorAssign({
    userId: USER,
    relayHostId: h.key.relayHostId,
    cellUrl: EDGE_URL
  })) as { assignmentEpoch: number }
  const signIn = () => h.activate(assignmentEpoch)
  const control = await signIn()
  const credentials = new RelayCredentialStore(h.relay['database'].store.database)
  const { inviteToken } = await credentials.createInvite(
    { userId: USER, relayHostId: h.key.relayHostId },
    DEVICE
  )
  let dials = 0
  const dial = async (token = inviteToken) => {
    const connId = `${h.key.relayHostId}.0.${String(++dials).padStart(22, '0')}`
    const answer = await h.relay.authorizePhone(connId, token)
    return { connId, answer, code: answer.ok ? 'admitted' : answer.code }
  }
  const invite = () =>
    h.state.db
      .prepare('SELECT state, attempt_count FROM relay_invites WHERE token_hash = ?')
      .get(hashCredential(inviteToken))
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

  // Held for its full lease instead, the invite refuses the same phone for 15 s and its pairing fails.
  it('goes to the next dial, and only to it, when the phone dropped before it was paired', async () => {
    const { h, credentials, dial } = await ownerOnEdge()
    const attach = async () => {
      const { connId, answer } = await dial()
      const generation = answer.ok ? answer.generation : 0
      expect((await h.relay.confirmSplice(connId, generation)).ok).toBe(true)
      const install = () =>
        credentials.installCredential({
          userId: USER,
          relayHostId: h.key.relayHostId,
          relayDeviceId: DEVICE,
          reqId: `install-${connId}`,
          newResumeTokenHash: hashCredential(connId),
          owningControlGeneration: generation,
          authorization: { mode: 'relay-basis', basisConnId: connId }
        })
      return { connId, install }
    }
    const dropped = await attach()
    await h.relay.spliceClosed(dropped.connId)
    expect((await dial()).code).toBe(4429)
    elapse(2 * SECOND)
    const next = await attach()
    // The dropped connection could otherwise spend the invite the next one holds.
    await expect(dropped.install()).rejects.toThrow('invalid_relay_basis')
    expect((await next.install()).currentVersion).toBe(1)
  })

  it.each<[string, (edge: Edge) => Promise<unknown>]>([
    ['expired', async () => elapse(10 * 60 * SECOND)],
    [
      'revoked',
      ({ h, credentials }) =>
        credentials.revoke({ userId: USER, relayHostId: h.key.relayHostId }, DEVICE)
    ],
    [
      'replaced by a newer one',
      ({ h, credentials }) =>
        credentials.createInvite({ userId: USER, relayHostId: h.key.relayHostId }, DEVICE)
    ],
    [
      'spent',
      async ({ h, credentials, dial }) => {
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
      }
    ]
  ])('refuses a resting invite with 4401 once it is %s', async (_name, end) => {
    const edge = await ownerOnEdge()
    const first = await edge.dial()
    await edge.h.relay.spliceClosed(first.connId)
    expect((await edge.dial()).code).toBe(4429)
    await end(edge)
    expect((await edge.dial()).code).toBe(4401)
  })

  it('answers a wrong secret 4401 whatever the real invite is doing', async () => {
    const { h, inviteToken, dial } = await ownerOnEdge()
    const wrong = [
      `${inviteToken.slice(0, -1)}${inviteToken.endsWith('A') ? 'B' : 'A'}`,
      hashCredential(inviteToken)
    ]
    const askAll = async () => Promise.all(wrong.map(async (token) => (await dial(token)).code))
    expect(await askAll()).toEqual([4401, 4401])
    const first = await dial()
    expect(await askAll()).toEqual([4401, 4401])
    await h.relay.spliceClosed(first.connId)
    expect(await askAll()).toEqual([4401, 4401])
  })
})
