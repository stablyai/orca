// Sessions for hosts whose sends go to the push edge (cloud/apps/push-edge). The gateway mints them
// and the edge checks them with a shared key and no lookup. Same 43 characters as a stored session:
//   "edge" (3 bytes) | host fingerprint (12) | expiry in seconds (4) | MAC (13)
// The marker is what the load balancer matches to route a send to the edge.
export const EDGE_SESSION_MARKER = 'edge'
const SIGNED_BYTES = 19
const MAC_BYTES = 13
const TOKEN_PATTERN = /^edge[A-Za-z0-9_-]{39}$/

export type EdgeSession =
  | { ok: true; hostFingerprint: string; expiresAt: number }
  | { ok: false; reason: 'unknown_session' | 'session_expired' }

// Node's types name no global CryptoKey.
export type EdgeSessionKey = Awaited<ReturnType<typeof crypto.subtle.importKey>>
export type EdgeLinkKeys = { session: EdgeSessionKey; internalBearer: string }

function toBase64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '')
}

function fromBase64Url(text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text.replaceAll('-', '+').replaceAll('_', '/'))
  return Uint8Array.from(binary, (character) => character.charCodeAt(0))
}

const hmac = { name: 'HMAC', hash: 'SHA-256' }

// One shared secret, two uses: session MACs, and the bearer on calls between gateway and edge.
export async function deriveEdgeLinkKeys(secret: string): Promise<EdgeLinkKeys> {
  if (secret.length < 32) {
    throw new Error('edge link secret must be at least 32 characters')
  }
  const encoder = new TextEncoder()
  const root = await crypto.subtle.importKey('raw', encoder.encode(secret), hmac, false, ['sign'])
  const derive = (label: string) => crypto.subtle.sign('HMAC', root, encoder.encode(label))
  const [session, internal] = await Promise.all([
    derive('orca-push-edge/session/v1'),
    derive('orca-push-edge/internal/v1')
  ])
  return {
    session: await crypto.subtle.importKey('raw', session, hmac, false, ['sign']),
    internalBearer: toBase64Url(new Uint8Array(internal))
  }
}

async function macOf(key: EdgeSessionKey, signed: Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, signed)).subarray(0, MAC_BYTES)
}

export function isEdgeSessionToken(token: string): boolean {
  return TOKEN_PATTERN.test(token)
}

export async function mintEdgeSessionToken(
  key: EdgeSessionKey,
  hostFingerprint: string,
  expiresAt: number
): Promise<string> {
  const signed = new Uint8Array(SIGNED_BYTES)
  signed.set(fromBase64Url(EDGE_SESSION_MARKER + hostFingerprint))
  new DataView(signed.buffer).setUint32(15, Math.floor(expiresAt / 1000), false)
  const token = new Uint8Array(SIGNED_BYTES + MAC_BYTES)
  token.set(signed)
  token.set(await macOf(key, signed), SIGNED_BYTES)
  return toBase64Url(token)
}

export async function readEdgeSessionToken(
  key: EdgeSessionKey,
  token: string,
  now: number
): Promise<EdgeSession> {
  if (!isEdgeSessionToken(token)) {
    return { ok: false, reason: 'unknown_session' }
  }
  const bytes = fromBase64Url(token)
  // The last character carries two spare bits; accept only the spelling we mint.
  if (toBase64Url(bytes) !== token) {
    return { ok: false, reason: 'unknown_session' }
  }
  const signed = bytes.slice(0, SIGNED_BYTES)
  const expected = await macOf(key, signed)
  let difference = 0
  for (const [index, byte] of expected.entries()) {
    difference |= byte ^ (bytes[SIGNED_BYTES + index] ?? 0)
  }
  if (difference !== 0) {
    return { ok: false, reason: 'unknown_session' }
  }
  const expiresAt = new DataView(signed.buffer).getUint32(15, false) * 1000
  return now > expiresAt
    ? { ok: false, reason: 'session_expired' }
    : { ok: true, hostFingerprint: token.slice(4, 20), expiresAt }
}
