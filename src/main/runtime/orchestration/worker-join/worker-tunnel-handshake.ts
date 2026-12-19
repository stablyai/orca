import nacl from 'tweetnacl'
import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'

/**
 * The worker tunnel's opening: the coordinator sends a fresh challenge; the worker answers with a
 * box sealed to the coordinator's pinned pairing key (from the join link) holding the challenge and
 * its join secret or tunnel credential; the coordinator's reply is sealed back with that key. So a
 * listener learns nothing, an old hello never passes a new challenge, and only the real coordinator
 * can answer.
 */
export const WORKER_TUNNEL_PATH = '/v1/worker-tunnel'
export const WORKER_TUNNEL_PROTOCOL_VERSION = 1

const b64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64')
const bytes = (text: string): Uint8Array => new Uint8Array(Buffer.from(text, 'base64'))

const B64 = () =>
  z
    .string()
    .max(65_536)
    .regex(/^[A-Za-z0-9+/]+={0,2}$/)

const Sealed = lazyZodSchema(() =>
  z.object({
    t: z.enum(['hello', 'reply']),
    v: z.literal(1),
    key: B64().optional(),
    nonce: B64(),
    box: B64()
  })
)

export const JoinFacts = lazyZodSchema(() =>
  z.object({
    // Shown in the coordinator's lists and logs: printable text only, no control or format characters.
    name: z
      .string()
      .min(1)
      .max(128)
      .regex(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+$/u),
    installationId: z.string().min(1).max(128),
    machineKey: z.string().regex(/^[0-9a-f]{64}$/),
    // The pool's manager (chart Deployment): joins to make the pool's pods, takes no work itself.
    role: z.literal('pool-manager').optional(),
    // An on-demand pool pod's one-time join token (its manager made it with the pod).
    podToken: z.string().min(1).max(128).optional()
  })
)

export const HelloPayload = lazyZodSchema(() =>
  z.discriminatedUnion('mode', [
    z.object({
      challenge: z.string(),
      mode: z.literal('join'),
      tokenId: z.string().min(1).max(64),
      secret: z.string().min(1).max(128),
      pairingCode: z.string().min(1).max(4096),
      facts: JoinFacts
    }),
    z.object({
      challenge: z.string(),
      mode: z.literal('resume'),
      environmentId: z.string().min(1).max(256),
      credential: z.string().min(1).max(128)
    })
  ])
)
export type HelloPayloadValue = z.infer<typeof HelloPayload>
type HelloBody = HelloPayloadValue extends infer T
  ? T extends unknown
    ? Omit<T, 'challenge'>
    : never
  : never

export const ReplyPayload = lazyZodSchema(() =>
  z.discriminatedUnion('t', [
    z.object({
      challenge: z.string(),
      t: z.literal('welcome'),
      environmentId: z.string().min(1).max(256),
      credential: z.string().max(128).optional(),
      epoch: z.number().int().min(1).optional()
    }),
    z.object({ challenge: z.string(), t: z.literal('refused'), code: z.string().max(64) }),
    // Proves the coordinator holds the pinned key before the worker serves any stream; `epoch` is
    // its term (absent in plain mode), checked before any stream too.
    z.object({
      challenge: z.string(),
      t: z.literal('accepted'),
      epoch: z.number().int().min(1).optional()
    })
  ])
)
export type ReplyPayloadValue = z.infer<typeof ReplyPayload>
type ReplyBody = ReplyPayloadValue extends infer T
  ? T extends unknown
    ? Omit<T, 'challenge'>
    : never
  : never

export function createChallenge(): string {
  return b64(nacl.randomBytes(32))
}

export function challengeMessage(challenge: string): string {
  return JSON.stringify({ t: 'challenge', v: WORKER_TUNNEL_PROTOCOL_VERSION, challenge })
}

export function readChallenge(text: string): string | null {
  try {
    const parsed = z
      .object({ t: z.literal('challenge'), v: z.literal(1), challenge: B64() })
      .safeParse(JSON.parse(text))
    return parsed.success ? parsed.data.challenge : null
  } catch {
    return null
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

function openBox(box: string, nonce: string, peerKey: Uint8Array, secretKey: Uint8Array): unknown {
  const nonceBytes = bytes(nonce)
  if (nonceBytes.length !== nacl.box.nonceLength || peerKey.length !== nacl.box.publicKeyLength) {
    return null
  }
  const opened = nacl.box.open(bytes(box), nonceBytes, peerKey, secretKey)
  return opened ? parseJson(Buffer.from(opened).toString('utf-8')) : null
}

/** The worker's hello and the one-time key the coordinator's reply is sealed to. */
export function sealHello(
  coordinatorPublicKeyB64: string,
  challenge: string,
  body: HelloBody
): { message: string; secretKey: Uint8Array } {
  const ephemeral = nacl.box.keyPair()
  const nonce = nacl.randomBytes(nacl.box.nonceLength)
  const plain = Buffer.from(JSON.stringify({ ...body, challenge }), 'utf-8')
  const box = nacl.box(plain, nonce, bytes(coordinatorPublicKeyB64), ephemeral.secretKey)
  const message = JSON.stringify({
    t: 'hello',
    v: 1,
    key: b64(ephemeral.publicKey),
    nonce: b64(nonce),
    box: b64(box)
  })
  return { message, secretKey: ephemeral.secretKey }
}

/** null unless the hello opens with this coordinator's key and answers this challenge. */
export function openHello(
  coordinatorSecretKey: Uint8Array,
  challenge: string,
  text: string
): { payload: HelloPayloadValue; workerKey: Uint8Array } | null {
  const sealed = Sealed.safeParse(parseJson(text))
  if (!sealed.success || sealed.data.t !== 'hello' || !sealed.data.key) {
    return null
  }
  const workerKey = bytes(sealed.data.key)
  const payload = HelloPayload.safeParse(
    openBox(sealed.data.box, sealed.data.nonce, workerKey, coordinatorSecretKey)
  )
  return payload.success && payload.data.challenge === challenge
    ? { payload: payload.data, workerKey }
    : null
}

export function sealReply(
  coordinatorSecretKey: Uint8Array,
  workerKey: Uint8Array,
  challenge: string,
  body: ReplyBody
): string {
  const nonce = nacl.randomBytes(nacl.box.nonceLength)
  const plain = Buffer.from(JSON.stringify({ ...body, challenge }), 'utf-8')
  const box = nacl.box(plain, nonce, workerKey, coordinatorSecretKey)
  return JSON.stringify({ t: 'reply', v: 1, nonce: b64(nonce), box: b64(box) })
}

/** null unless the pinned coordinator sealed it for this hello's challenge. */
export function openReply(
  coordinatorPublicKeyB64: string,
  helloSecretKey: Uint8Array,
  challenge: string,
  text: string
): ReplyPayloadValue | null {
  const sealed = Sealed.safeParse(parseJson(text))
  if (!sealed.success || sealed.data.t !== 'reply') {
    return null
  }
  const reply = ReplyPayload.safeParse(
    openBox(sealed.data.box, sealed.data.nonce, bytes(coordinatorPublicKeyB64), helloSecretKey)
  )
  return reply.success && reply.data.challenge === challenge ? reply.data : null
}
