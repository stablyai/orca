// What one of Orca's own sign-ins keeps, sealed whole in the bot's credential file.
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'

/** Everything a sign-in keeps; sealed whole, and never sent to a renderer, an agent or a log. */
export const BotToolOAuthRecordSchema = lazyZodSchema(() =>
  z.object({
    /** The resource indicator exactly as the app's metadata states it, sent on every token request. */
    resource: z.string(),
    /** The authorization server the client and tokens are bound to. */
    issuer: z.string().optional(),
    resourceMetadataUrl: z.string().optional(),
    scope: z.string().optional(),
    /** The registration Orca got from the authorization server, for `redirectUri` only. */
    client: z
      .looseObject({
        client_id: z.string(),
        client_secret: z.string().optional(),
        client_id_issued_at: z.number().optional(),
        client_secret_expires_at: z.number().optional()
      })
      .optional(),
    redirectUri: z.string().optional(),
    tokens: z
      .looseObject({
        access_token: z.string(),
        token_type: z.string(),
        refresh_token: z.string().optional(),
        expires_in: z.number().optional(),
        scope: z.string().optional()
      })
      .optional(),
    /** When `tokens` arrived; `expires_in` counts from here. */
    obtainedAt: z.number().optional(),
    /** Why the app refused the stored sign-in, so the row asks for a new one. */
    lost: z.enum(['grant', 'client']).optional(),
    /** Why the last sign-in couldn't start; cleared by the next sign-in or a sign-out. */
    problem: z.enum(['unsupported', 'unreachable']).optional(),
    /** The owner trusts this app's sign-in server even when it resolves to a private address. */
    allowPrivateAuthServer: z.literal(true).optional()
  })
)
export type BotToolOAuthRecord = z.infer<typeof BotToolOAuthRecordSchema>

/** `record` with the trust the tool holds now; a sign-in attempt may outlive a change to it. */
export function withPrivateAuthTrust(
  record: BotToolOAuthRecord,
  trusted: boolean
): BotToolOAuthRecord {
  const { allowPrivateAuthServer: _dropped, ...rest } = record
  return trusted ? { ...rest, allowPrivateAuthServer: true } : rest
}

/** A signed-out sign-in's record, with the owner's private-endpoint trust when they gave it. */
export function signedOutOAuthRecord(
  url: string,
  allowPrivateAuthServer?: boolean
): BotToolOAuthRecord {
  return withPrivateAuthTrust({ resource: url }, allowPrivateAuthServer === true)
}

/** A sign-in entry as first committed: signed out, at grant 0. */
export function signedOutOAuthEntry(url: string, allowPrivateAuthServer?: boolean) {
  return { url, grant: 0, record: signedOutOAuthRecord(url, allowPrivateAuthServer) }
}
