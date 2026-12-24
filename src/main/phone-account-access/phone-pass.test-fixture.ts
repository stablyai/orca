// The sign-in service's published keys and the passes it signs, with real keys and signatures.
import { generateKeyPairSync, sign } from 'node:crypto'
import nacl from 'tweetnacl'

export const phone = nacl.box.keyPair()
export const thief = nacl.box.keyPair()
export const b64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64')

export const AUTH = 'https://login.example.test'
const signingKey = (kid: string) => ({
  kid,
  ...generateKeyPairSync('ec', { namedCurve: 'P-256' })
})
export const firstKey = signingKey('key-1')
export const secondKey = signingKey('key-2')
type Auth = {
  online: boolean
  published: (typeof firstKey)[]
  ahead: number
  fetches: string[]
  beforeAnswer: (() => void) | null
}
const fresh = (): Auth => ({
  online: true,
  published: [firstKey],
  ahead: 0,
  fetches: [],
  beforeAnswer: null
})
export const auth = fresh()
export const resetAuth = (): void => void Object.assign(auth, fresh())

export const authFetch: typeof globalThis.fetch = async (input) => {
  auth.fetches.push(String(input))
  auth.beforeAnswer?.()
  if (!auth.online) {
    throw new TypeError('fetch failed')
  }
  return Response.json(
    {
      keys: auth.published.map(({ kid, publicKey }) => ({
        ...publicKey.export({ format: 'jwk' }),
        kid,
        use: 'sig',
        alg: 'ES256'
      }))
    },
    { headers: { date: new Date(Date.now() + auth.ahead).toUTCString() } }
  )
}

const part = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url')
/** A pass as the sign-in service signs it, on that service's clock. */
export function pass(
  over: Record<string, unknown> = {},
  key = firstKey,
  header: Record<string, unknown> = { alg: 'ES256', kid: key.kid }
): string {
  const iat = Math.floor((Date.now() + auth.ahead) / 1000)
  const signed = `${part(header)}.${part({
    iss: AUTH,
    aud: 'orca-phone-pass',
    purpose: 'phone-pass',
    sub: 'ada',
    sid: 'rtf_phone',
    phoneKey: b64(phone.publicKey),
    iat,
    exp: iat + 135 * 60,
    ...over
  })}`
  const signature = sign('sha256', Buffer.from(signed), {
    key: key.privateKey,
    dsaEncoding: 'ieee-p1363'
  })
  return `${signed}.${signature.toString('base64url')}`
}
