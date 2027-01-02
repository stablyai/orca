import { expect, it } from 'vitest'
import {
  edgeHostSlot,
  edgeReceiptSlot,
  edgeRolloutPoint,
  mintEdgeReceiptId
} from './edge-host-slot.js'
import {
  deriveEdgeLinkKeys,
  mintEdgeSessionToken,
  readEdgeSessionToken
} from './edge-session-token.js'
import { PushHostSessionResponseSchema } from './host-auth-messages.js'

const HOST = 'Ab3_-xYz01234567'
const expiresAt = 1_900_000_000_000

it('mints a session that shipped desktops accept and only the shared key can read', async () => {
  const { session } = await deriveEdgeLinkKeys('a'.repeat(32))
  const token = await mintEdgeSessionToken(session, HOST, expiresAt)
  expect(token.startsWith('edge')).toBe(true)
  PushHostSessionResponseSchema.parse({ sessionToken: token, expiresAt, hostFingerprint: HOST })
  expect(await readEdgeSessionToken(session, token, expiresAt)).toEqual({
    ok: true,
    hostFingerprint: HOST,
    expiresAt
  })
  expect(await readEdgeSessionToken(session, token, expiresAt + 1)).toMatchObject({
    reason: 'session_expired'
  })
  const other = await deriveEdgeLinkKeys('b'.repeat(32))
  expect(await readEdgeSessionToken(other.session, token, 0)).toMatchObject({ ok: false })
})

it('refuses a session with any character changed', async () => {
  const { session } = await deriveEdgeLinkKeys('a'.repeat(32))
  const token = await mintEdgeSessionToken(session, HOST, expiresAt)
  for (let index = 0; index < token.length; index++) {
    const changed =
      token.slice(0, index) + (token[index] === 'A' ? 'B' : 'A') + token.slice(index + 1)
    expect(await readEdgeSessionToken(session, changed, 0)).toMatchObject({ ok: false })
  }
})

it('finds the issuing host slot from a receipt id, and not from a gateway receipt', () => {
  expect(edgeReceiptSlot(mintEdgeReceiptId(HOST))).toBe(edgeHostSlot(HOST))
  expect(edgeReceiptSlot(crypto.randomUUID())).toBeNull()
  expect(edgeRolloutPoint(HOST)).toBeLessThan(100)
})
