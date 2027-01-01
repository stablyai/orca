import { z } from 'zod'
import { SharePublicKeySchema } from './share-messages.js'

// Proof that a phone's key belongs to a sign-in: a JWS the sign-in service signs (ES256, its published
// keys) when a phone signs in or refreshes. The computer checks it itself, so whoever runs the
// connector can't open one. The connector only passes it on.
export const PHONE_PASS_AUDIENCE = 'orca-phone-pass'
export const PHONE_PASS_PURPOSE = 'phone-pass'

export const PhonePassSchema = z.string().min(1).max(4096)

export const PhonePassClaimsSchema = z.object({
  iss: z.string().min(1),
  aud: z.literal(PHONE_PASS_AUDIENCE),
  purpose: z.literal(PHONE_PASS_PURPOSE),
  // The account, and the sign-in as auth's session routes and removedSessionIds name it.
  sub: z.string().min(1).max(128),
  sid: z.string().min(1).max(256),
  // Curve25519, base64: what the pairing code is sealed to.
  phoneKey: SharePublicKeySchema,
  iat: z.number().int().positive(),
  exp: z.number().int().positive()
})
export type PhonePassClaims = z.infer<typeof PhonePassClaimsSchema>
