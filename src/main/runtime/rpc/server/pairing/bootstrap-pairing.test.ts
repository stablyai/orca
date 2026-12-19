import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  encodeBootstrapPairingLink,
  parseBootstrapPairingLink,
  BOOTSTRAP_PAIRING_MAX_TTL_MS,
  type BootstrapPairing
} from '../../../../../shared/remote-runtime/pairing/bootstrap-pairing-link'
import { decodePairingOffer } from '../../../../../shared/remote-runtime/pairing/pairing'
import {
  resolveBootstrapPairing,
  type BootstrapFetch
} from '../../../../ipc/runtime-environments/pairing/bootstrap-pairing-resolve'
import {
  answerBootstrapPairing,
  bootstrapAdoption,
  bootstrapDeviceEntry,
  mustRetireAnsweredBootstrap,
  readBootstrapMarker,
  writeBootstrapMarker
} from './bootstrap-pairing'

const NOW = 1_800_000_000_000
const KEY = 'S2V5S2V5S2V5S2V5S2V5S2V5S2V5S2V5S2V5S2V5S2U='
const OTHER_KEY = 'T3RoZXJLZXlPdGhlcktleU90aGVyS2V5T3RoZXJLZXk='
const PAIRING: BootstrapPairing = {
  v: 1,
  endpoint: 'ws://203.0.113.10:6768',
  deviceId: '6f9619ff-8b86-4011-b42d-00c04fc964ff',
  token: 'A'.repeat(43),
  expiresAt: NOW + 60_000,
  name: 'coordinator'
}

function serve(answer: unknown, status = 200): BootstrapFetch {
  return async () => new Response(JSON.stringify(answer), { status })
}

describe('bootstrap pairing', () => {
  it('pairs only with the key the server proved with the link token', async () => {
    const link = encodeBootstrapPairingLink(PAIRING)
    expect(parseBootstrapPairingLink(link)).toEqual(PAIRING)
    const row = bootstrapDeviceEntry(PAIRING, NOW)
    const honest = answerBootstrapPairing(row, PAIRING.token, KEY, NOW)
    const resolved = await resolveBootstrapPairing(link, serve(honest), () => NOW)
    expect(resolved.state).toBe('ready')
    const offer = decodePairingOffer(resolved.state === 'ready' ? resolved.pairingCode : '')
    expect(offer).toMatchObject({
      publicKeyB64: KEY,
      deviceToken: PAIRING.token,
      pairedDeviceId: PAIRING.deviceId,
      endpoint: PAIRING.endpoint
    })

    // Someone at that address without the token swaps in their own key: refused, never pinned.
    const forged = { ...honest, publicKeyB64: OTHER_KEY }
    expect(await resolveBootstrapPairing(link, serve(forged), () => NOW)).toEqual({
      state: 'invalid',
      reason: 'proof-mismatch'
    })
    const wrongToken = answerBootstrapPairing(row, 'B'.repeat(43), OTHER_KEY, NOW)
    expect((await resolveBootstrapPairing(link, serve(wrongToken), () => NOW)).state).toBe(
      'invalid'
    )
  })

  it('answers once: never after a sign-in, after expiry, or for an ordinary ticket', () => {
    const row = bootstrapDeviceEntry(PAIRING, NOW)
    expect(answerBootstrapPairing({ ...row, lastSeenAt: NOW }, PAIRING.token, KEY, NOW)).toBeNull()
    expect(answerBootstrapPairing(row, PAIRING.token, KEY, PAIRING.expiresAt)).toBeNull()
    const { offerExpiresAt: _never, ...unbounded } = row
    expect(answerBootstrapPairing(unbounded, PAIRING.token, KEY, NOW)).toBeNull()
  })

  it('waits while the server is not up or offers nothing, and refuses an expired link', async () => {
    const link = encodeBootstrapPairingLink(PAIRING)
    const down: BootstrapFetch = async () => {
      throw new Error('ECONNREFUSED')
    }
    expect((await resolveBootstrapPairing(link, down, () => NOW)).state).toBe('waiting')
    expect((await resolveBootstrapPairing(link, serve('not found', 404), () => NOW)).state).toBe(
      'waiting'
    )
    expect(await resolveBootstrapPairing(link, serve(null), () => PAIRING.expiresAt)).toEqual({
      state: 'invalid',
      reason: 'expired'
    })
    expect((await resolveBootstrapPairing('orca://pair?code=abc', serve(null))).state).toBe(
      'not-bootstrap'
    )
  })

  it('a used link never comes back: not after a restart, an upgrade, or an HA takeover', async () => {
    const home = await mkdtemp(join(tmpdir(), 'orca-bootstrap-'))
    try {
      const first = {
        adopted: new Set([PAIRING.deviceId]),
        answered: new Set<string>(),
        retired: new Set<string>()
      }
      await writeBootstrapMarker(home, first)
      const restarted = await readBootstrapMarker(home)
      expect(bootstrapAdoption(restarted, PAIRING.deviceId)).toBe('adopted')
      // An upgrade that sets another link adds no second owner.
      expect(bootstrapAdoption(restarted, '00000000-0000-4000-8000-000000000000')).toBe('refused')

      // HA: the key went out in an earlier term; this copy still shows the row unused.
      const answered = { ...restarted, answered: new Set([PAIRING.deviceId]) }
      await writeBootstrapMarker(home, answered)
      const takeover = await readBootstrapMarker(home)
      const row = bootstrapDeviceEntry(PAIRING, NOW)
      expect(mustRetireAnsweredBootstrap(takeover, row)).toBe(true)
      expect(mustRetireAnsweredBootstrap(takeover, { ...row, lastSeenAt: NOW })).toBe(false)
      // Once retired unused, only a new link (a new install command) may pair.
      const retired = { ...takeover, retired: new Set([PAIRING.deviceId]) }
      expect(mustRetireAnsweredBootstrap(retired, row)).toBe(false)
      expect(bootstrapAdoption(retired, '00000000-0000-4000-8000-000000000000')).toBe('new')
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  })

  it('a hand-set link never outlives the longest TTL', () => {
    const forever = { ...PAIRING, expiresAt: NOW + 10 * BOOTSTRAP_PAIRING_MAX_TTL_MS }
    expect(bootstrapDeviceEntry(forever, NOW).offerExpiresAt).toBe(
      NOW + BOOTSTRAP_PAIRING_MAX_TTL_MS
    )
  })
})
