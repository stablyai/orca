// Checks a phone's pass against the sign-in service's published keys, on that service's clock.
import { createPublicKey, verify, type KeyObject } from 'node:crypto'
import * as z from 'zod'
import { PhonePassClaimsSchema } from '../../../cloud/packages/connector-contract/src/phone-pass'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'

const REFRESH_MS = 60 * 60_000
// A pass that fails may be newer than the keys or the clock held; asked again at most this often.
const RECHECK_MS = 60_000
// With the service down, held keys still count this long.
const KEEP_MS = 24 * 60 * 60_000
const FETCH_TIMEOUT_MS = 5_000
const CLOCK_ALLOWANCE_MS = 5 * 60_000
const MAX_LIFE_S = 3 * 60 * 60

/** `until`: when it stops counting, on this computer's clock. */
export type PhonePass = { accountId: string; sessionId: string; phoneKey: string; until: number }
export type PhonePassProblem = 'bad_pass' | 'pass_expired' | 'try_again'

const Header = lazyZodSchema(() => z.object({ alg: z.literal('ES256'), kid: z.string() }))
const Key = lazyZodSchema(() =>
  z.looseObject({ kid: z.string(), kty: z.literal('EC'), crv: z.literal('P-256') })
)
// Any other kind of key is passed over.
const Keys = lazyZodSchema(() => z.object({ keys: z.array(Key.nullable().catch(null)).max(20) }))

function json(part: string): unknown {
  try {
    return JSON.parse(Buffer.from(part, 'base64url').toString('utf8'))
  } catch {
    return null
  }
}

export class PhonePassVerifier {
  private keys: ReadonlyMap<string, KeyObject> = new Map()
  private fetchedAt = -Infinity
  private failedAt = -Infinity
  private fetching: Promise<boolean> | null = null
  // The service's clock minus this computer's.
  private ahead = 0

  /** `origin`: the sign-in service, which is also the issuer it signs as. */
  constructor(private readonly deps: { origin: string; fetchImpl: typeof globalThis.fetch }) {}

  async verify(token: string | undefined): Promise<PhonePass | PhonePassProblem> {
    if (!token) {
      return 'bad_pass'
    }
    const held = this.check(token)
    // Either way, so a clock set back counts as old.
    const age = Math.abs(Date.now() - this.fetchedAt)
    if (age <= (typeof held === 'string' ? RECHECK_MS : REFRESH_MS)) {
      return held
    }
    this.fetching ??= this.fetchKeys().finally(() => (this.fetching = null))
    const fetched = await this.fetching
    const found = this.check(token)
    return fetched || (found !== 'bad_pass' && age <= KEEP_MS) ? found : 'try_again'
  }

  private check(token: string): PhonePass | 'bad_pass' | 'pass_expired' {
    const [head, body = '', signature = '', ...rest] = token.split('.')
    const key = this.keys.get(Header.safeParse(json(head)).data?.kid ?? '')
    const signed = Buffer.from(`${head}.${body}`)
    if (
      !key ||
      rest.length > 0 ||
      !verify(
        'sha256',
        signed,
        { key, dsaEncoding: 'ieee-p1363' },
        Buffer.from(signature, 'base64url')
      )
    ) {
      return 'bad_pass'
    }
    const claims = PhonePassClaimsSchema.safeParse(json(body)).data
    if (
      claims?.iss !== this.deps.origin ||
      claims.exp - claims.iat > MAX_LIFE_S ||
      claims.iat * 1000 > Date.now() + this.ahead + CLOCK_ALLOWANCE_MS
    ) {
      return 'bad_pass'
    }
    const until = claims.exp * 1000 + CLOCK_ALLOWANCE_MS - this.ahead
    return until > Date.now()
      ? { accountId: claims.sub, sessionId: claims.sid, phoneKey: claims.phoneKey, until }
      : 'pass_expired'
  }

  /** Replaces the keys held, so one the service withdrew stops counting. */
  private async fetchKeys(): Promise<boolean> {
    // Several phones waiting on one failed fetch don't each wait out another.
    if (Math.abs(Date.now() - this.failedAt) < FETCH_TIMEOUT_MS) {
      return false
    }
    try {
      const response = await this.deps.fetchImpl(`${this.deps.origin}/.well-known/jwks.json`, {
        redirect: 'error',
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
      })
      const { keys } = Keys.parse(await response.json())
      const serverNow = Date.parse(response.headers.get('date') ?? '')
      if (!response.ok || !Number.isFinite(serverNow)) {
        throw new Error('unreadable keys')
      }
      this.keys = new Map(
        keys.flatMap((key) => (key ? [[key.kid, createPublicKey({ key, format: 'jwk' })]] : []))
      )
      this.fetchedAt = Date.now()
      this.ahead = serverNow - this.fetchedAt
      return true
    } catch {
      this.failedAt = Date.now()
      return false
    }
  }
}
