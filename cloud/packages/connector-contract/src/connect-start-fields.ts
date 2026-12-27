import { z } from 'zod'

// 32 random bytes, base64url: the loopback's nonce, and the one-time result code.
export const CONNECTOR_CONNECT_CODE_PATTERN = /^[A-Za-z0-9_-]{43}$/
export const ConnectCodeSchema = z.string().regex(CONNECTOR_CONNECT_CODE_PATTERN)

// What every start of a browser trip may say: where on this machine it ends (connect-messages.ts),
// and to offer the service's account picker again.
export const ConnectStartFields = {
  v: z.literal(1),
  loopbackPort: z.number().int().min(1024).max(65_535).optional(),
  loopbackNonce: ConnectCodeSchema.optional(),
  switchAccount: z.literal(true).optional()
}

/** The loopback is given whole or not at all. */
export const loopbackIsWhole = (start: { loopbackPort?: number; loopbackNonce?: string }) =>
  (start.loopbackPort === undefined) === (start.loopbackNonce === undefined)
export const LOOPBACK_NOT_WHOLE = { message: 'loopbackPort and loopbackNonce go together' }
