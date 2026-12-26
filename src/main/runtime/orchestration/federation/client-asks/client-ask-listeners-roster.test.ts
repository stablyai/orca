import { afterEach, describe, expect, it } from 'vitest'
import { PeerMailPullParams } from '#shared/rpc-contract/orchestration/orchestration-peer-mail-params'
import type { RuntimeKey } from '../../../construction/runtime-key'
import type { OrchestrationDb } from '../../db/orchestration-db'
import {
  CLIENT_INSTALLATIONS_PER_DEVICE,
  CLIENT_ROSTER_LIVE_MS,
  clientAskPullEnded,
  clientAskPullStarted,
  connectedClientRosters,
  listeningClients,
  requireListeningClient
} from './client-ask-listeners'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the listeners only use a runtime as a map key.
const serverOwner = () => ({}) as RuntimeKey

const UUID_A = '5d0c3c5e-0a8b-4b8e-9f3e-1c2d3e4f5a6b'

describe("the computers a server's bot list names", () => {
  let db: OrchestrationDb | null = null
  afterEach(() => {
    db?.close()
    db = null
  })

  it("never lets an older session's ended pull touch a newer session", () => {
    const owner = serverOwner()
    const caller = { deviceId: 'device_a', fingerprint: 'fp_a' }
    const old = clientAskPullStarted(
      owner,
      caller,
      { session: 'old', installationId: UUID_A, name: 'Mac' },
      1_000
    )!
    const newer = clientAskPullStarted(
      owner,
      caller,
      { session: 'new', installationId: UUID_A, name: 'Mac' },
      2_000
    )!
    clientAskPullEnded(owner, newer, 'answered', 2_000)
    clientAskPullEnded(owner, old, 'caller_gone', 3_000)
    clientAskPullEnded(owner, old, 'answered', 90_000)

    expect(connectedClientRosters(owner, null, 2_000 + CLIENT_ROSTER_LIVE_MS)).toHaveLength(1)
    expect(connectedClientRosters(owner, null, 2_001 + CLIENT_ROSTER_LIVE_MS)).toEqual([])
  })

  it('keeps a bounded number of installations per paired device, dropping its least recently seen', () => {
    const owner = serverOwner()
    for (let index = 0; index <= CLIENT_INSTALLATIONS_PER_DEVICE; index += 1) {
      clientAskPullStarted(
        owner,
        { deviceId: 'device_a', fingerprint: 'fp_a' },
        { session: `s${index}`, installationId: `install_${index}`, name: `Mac ${index}` },
        1_000 + index
      )
    }
    clientAskPullStarted(
      owner,
      { deviceId: 'device_b', fingerprint: 'fp_b' },
      { session: 'sb', installationId: 'install_b', name: 'Other Mac' },
      1_500
    )

    const listed = connectedClientRosters(owner, null, 2_000).map((client) => client.onClient)
    expect(listed).toHaveLength(CLIENT_INSTALLATIONS_PER_DEVICE + 1)
    expect(listed).not.toContain('install_0')
    expect(listed).toContain('install_b')
  })

  it('keeps valid bot specialties and drops malformed ones without dropping the bot', () => {
    const owner = serverOwner()
    const parsed = PeerMailPullParams.parse({
      waitMs: 0,
      clientAsks: {
        session: 's_spec',
        installationId: UUID_A,
        name: 'Mac',
        bots: [
          { id: 'bot-ok', name: 'Alpha', specialty: '  Backend\nPR reviews  ' },
          { id: 'bot-plain', name: 'Beta' },
          { id: 'bot-long', name: 'Gamma', specialty: 'x'.repeat(121) },
          { id: 'bot-bidi', name: 'Delta', specialty: ' \u202e ' }
        ]
      }
    })
    clientAskPullStarted(
      owner,
      { deviceId: 'device_a', fingerprint: 'fp_a' },
      parsed.clientAsks!,
      1_000
    )
    expect(connectedClientRosters(owner, null, 2_000)).toEqual([
      {
        name: 'Mac',
        onClient: UUID_A,
        bots: [
          { id: 'bot-ok', name: 'Alpha', specialty: 'Backend PR reviews' },
          { id: 'bot-plain', name: 'Beta' },
          { id: 'bot-long', name: 'Gamma' },
          { id: 'bot-bidi', name: 'Delta' }
        ]
      }
    ])
  })
})

describe('a suspend or resume on this computer', () => {
  const one = (owner: ReturnType<typeof serverOwner>, at: number, generation: number) =>
    clientAskPullStarted(
      owner,
      { deviceId: 'device_a', fingerprint: 'fp_a' },
      { session: 'same', installationId: 'install_a', name: 'Mac A' },
      at,
      generation
    )!

  it("never lets an older pull of the same session end or refresh the newer one's state", () => {
    for (const [oldGeneration, newGeneration] of [
      [0, 2],
      [2, 2]
    ] as const) {
      const owner = serverOwner()
      // The session's pull open before a reconnect, then the one after it.
      const older = one(owner, 1_000, oldGeneration)
      one(owner, 1_200, newGeneration)
      clientAskPullEnded(owner, older, 'answered', 1_400, newGeneration)
      expect(listeningClients(owner, 'install_a')[0]?.seenAt).toBe(1_200)
      clientAskPullEnded(owner, older, 'caller_gone', 1_500, newGeneration)

      expect(connectedClientRosters(owner, null, 2_000, newGeneration)).toHaveLength(1)
      expect(
        requireListeningClient(owner, 'install_a', '', null, 2_000, newGeneration).deviceId
      ).toBe('device_a')
    }
  })
})
