import { createHmac, timingSafeEqual } from 'node:crypto'
import { readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  BOOTSTRAP_PAIRING_MAX_TTL_MS,
  type BootstrapPairing
} from '../../../../../shared/remote-runtime/pairing/bootstrap-pairing-link'
import type { DeviceEntry, TokenDeviceEntry } from './device-entry'
import { hashPairingToken } from './device-token-hash'

/** What a server answers a bootstrap with: its pairing key, proven with the link's token. */
export type BootstrapPairingAnswer = { v: 1; publicKeyB64: string; proof: string }

const PROOF_LABEL = 'orca-bootstrap-pairing-v1'

/** HMAC over the device id and the server key, under a key derived from the one-time token (the
 *  token itself is never sent before the encrypted sign-in). */
export function bootstrapPairingProof(
  token: string,
  deviceId: string,
  publicKeyB64: string
): string {
  const key = createHmac('sha256', token).update(PROOF_LABEL).digest()
  return createHmac('sha256', key).update(`${deviceId}\n${publicKeyB64}`).digest('base64url')
}

export function isValidBootstrapPairingProof(
  token: string,
  deviceId: string,
  answer: BootstrapPairingAnswer
): boolean {
  const expected = Buffer.from(bootstrapPairingProof(token, deviceId, answer.publicKeyB64))
  const actual = Buffer.from(answer.proof)
  return expected.length === actual.length && timingSafeEqual(expected, actual)
}

/** The registry row a bootstrap becomes: a single-use runtime ticket that expires with the link. */
export function bootstrapDeviceEntry(pairing: BootstrapPairing, now: number): TokenDeviceEntry {
  return {
    deviceId: pairing.deviceId,
    token: pairing.token,
    tokenHash: hashPairingToken(pairing.token),
    name: 'Install link',
    scope: 'runtime',
    pairedAt: now,
    lastSeenAt: 0,
    ticket: true,
    pairingReach: 'network',
    // A link set by hand (an existing Secret) never outlives the longest TTL Orca mints.
    offerExpiresAt: Math.min(pairing.expiresAt, now + BOOTSTRAP_PAIRING_MAX_TTL_MS),
    // Its own creator: no other offer request (`orca pair`, Share this computer) reuses or prunes it.
    createdByDeviceId: pairing.deviceId
  }
}

/** Answers only for a bootstrap row nobody has signed in with yet, before it expires. */
export function answerBootstrapPairing(
  row: DeviceEntry | null,
  token: string | undefined,
  publicKeyB64: string | null,
  now: number
): BootstrapPairingAnswer | null {
  if (
    !row ||
    !token ||
    !publicKeyB64 ||
    row.ticket !== true ||
    row.lastSeenAt !== 0 ||
    row.offerExpiresAt === undefined ||
    row.offerExpiresAt <= now
  ) {
    return null
  }
  return { v: 1, publicKeyB64, proof: bootstrapPairingProof(token, row.deviceId, publicKeyB64) }
}

export const BOOTSTRAP_MARKER_FILE = 'pairing-bootstrap.json'

/** What this home did with install links: adopted on first start, answered (key handed out),
 *  and retired unused. A link gone from the registry was used or revoked and is never re-added. */
export type BootstrapMarker = {
  adopted: ReadonlySet<string>
  answered: ReadonlySet<string>
  retired: ReadonlySet<string>
}

const EMPTY_MARKER: BootstrapMarker = {
  adopted: new Set(),
  answered: new Set(),
  retired: new Set()
}

function idsOf(value: unknown): Set<string> {
  return new Set(
    Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : []
  )
}

export async function readBootstrapMarker(home: string): Promise<BootstrapMarker> {
  let text: string
  try {
    text = await readFile(join(home, BOOTSTRAP_MARKER_FILE), 'utf8')
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return EMPTY_MARKER
    }
    throw error
  }
  const parsed: unknown = JSON.parse(text)
  if (!parsed || typeof parsed !== 'object') {
    return EMPTY_MARKER
  }
  return {
    adopted: idsOf('adopted' in parsed ? parsed.adopted : undefined),
    answered: idsOf('answered' in parsed ? parsed.answered : undefined),
    retired: idsOf('retired' in parsed ? parsed.retired : undefined)
  }
}

/** Writes the marker atomically and returns the bytes written (what a hand-over must confirm). */
export async function writeBootstrapMarker(home: string, marker: BootstrapMarker): Promise<string> {
  const path = join(home, BOOTSTRAP_MARKER_FILE)
  const text = JSON.stringify({
    adopted: [...marker.adopted],
    answered: [...marker.answered],
    retired: [...marker.retired]
  })
  await writeFile(`${path}.next`, text, { mode: 0o600 })
  await rename(`${path}.next`, path)
  return text
}

/** First start adopts the link; a later, different link only once every earlier one was retired
 *  unused (a failover lost its use), so an upgrade never adds a second owner. */
export function bootstrapAdoption(
  marker: BootstrapMarker,
  deviceId: string
): 'new' | 'adopted' | 'refused' {
  if (marker.adopted.has(deviceId)) {
    return 'adopted'
  }
  return [...marker.adopted].every((id) => marker.retired.has(id)) ? 'new' : 'refused'
}

/** HA: a link an earlier term answered but this copy shows unused may have been used after the
 *  last hand-over; it is retired instead of answered again. */
export function mustRetireAnsweredBootstrap(
  marker: BootstrapMarker,
  row: DeviceEntry | null
): boolean {
  return (
    !!row &&
    row.lastSeenAt === 0 &&
    marker.answered.has(row.deviceId) &&
    !marker.retired.has(row.deviceId)
  )
}
