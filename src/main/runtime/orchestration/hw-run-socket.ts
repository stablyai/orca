import { randomBytes, verify, type KeyObject } from 'node:crypto'
import { createServer } from 'node:net'
import { z } from 'zod'
import type { createHwRunAdmission } from './hw-run-admission'

const MAX_FRAME = 24 * 1024
const boundedText = (limit: number) =>
  z
    .string()
    .refine(
      (text) => text.trim().length > 0 && !text.includes('\0') && Buffer.byteLength(text) <= limit
    )
const requestSchema = z.lazy(() => {
  const id = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/)
  const requestKey = z.string().regex(/^[A-Za-z0-9_.:-]{1,100}$/)
  const actor = z.strictObject({
    issuer: z.string().min(1).max(512),
    subject: z.string().min(1).max(512)
  })
  const receipt = z.strictObject({ runId: id, taskId: id, dispatchId: id })
  const ownedFields = { actor, jobId: id, receipt }
  const mailBody = boundedText(4096).refine(
    (text) =>
      !Array.from(text).some((character) => {
        const code = character.charCodeAt(0)
        return (
          (code < 32 && code !== 9 && code !== 10 && code !== 13) || (code >= 127 && code <= 159)
        )
      })
  )
  return z.discriminatedUnion('op', [
    z.strictObject({
      op: z.literal('submit'),
      actor,
      jobId: id,
      projectRef: z.string().regex(/^[a-f0-9]{64}$/),
      requestKey,
      description: boundedText(8000)
    }),
    z.strictObject({ op: z.enum(['status', 'result', 'cancel']), ...ownedFields }),
    z.strictObject({ op: z.literal('send'), ...ownedFields, requestKey, message: mailBody })
  ])
})
const envelope = z.lazy(() =>
  z.strictObject({
    payload: z.string().regex(/^[A-Za-z0-9_-]+$/),
    signature: z.string().regex(/^[A-Za-z0-9_-]{86}$/)
  })
)

type Request = z.infer<typeof requestSchema>
type Reply = Record<string, string>

export function hwRunSignatureInput(challenge: Buffer, payload: Buffer): Buffer {
  return Buffer.concat([Buffer.from('orca-hw-run-v1\0'), challenge, payload])
}

export function createHwRunSocket(options: {
  publicKey: KeyObject
  admission: ReturnType<typeof createHwRunAdmission>
  execute: (request: Request, nativeRepoId: string) => Promise<Reply>
}) {
  if (
    process.platform !== 'linux' ||
    options.publicKey.type !== 'public' ||
    options.publicKey.asymmetricKeyType !== 'ed25519'
  ) {
    throw new Error('HW-run requires Linux and a dedicated Ed25519 public key.')
  }
  const utf8 = new TextDecoder('utf-8', { fatal: true })
  const { publicKey, admission, execute } = options

  async function dispatch(challenge: Buffer, frame: Buffer) {
    const signed = envelope.parse(JSON.parse(utf8.decode(frame)))
    const payload = Buffer.from(signed.payload, 'base64url')
    const signature = Buffer.from(signed.signature, 'base64url')
    if (
      payload.toString('base64url') !== signed.payload ||
      signature.toString('base64url') !== signed.signature ||
      !verify(null, hwRunSignatureInput(challenge, payload), publicKey, signature)
    ) {
      return undefined
    }
    const req = requestSchema.parse(JSON.parse(utf8.decode(payload)))
    const nativeRepoId =
      req.op === 'submit'
        ? await admission.start(req.actor, req.projectRef)
        : (await admission.job(req.actor, req.op, req.jobId, req.receipt))?.nativeRepoId
    if (nativeRepoId === undefined) {
      return undefined
    }
    try {
      return { ok: true, result: await execute(req, nativeRepoId) }
    } catch {
      return { ok: false, error: 'unavailable' }
    }
  }

  const pending = new Set<Promise<void>>()
  const server = createServer((socket) => {
    const challenge = randomBytes(32)
    let buffer = Buffer.alloc(0)
    const deadline = setTimeout(() => socket.destroy(), 3000)
    socket.once('close', () => clearTimeout(deadline))
    socket.on('error', () => socket.destroy())
    socket.write(`${JSON.stringify({ challenge: challenge.toString('base64url') })}\n`)
    socket.on('data', (chunk: Buffer) => {
      if (buffer.length + chunk.length > MAX_FRAME) {
        socket.destroy()
        return
      }
      buffer = Buffer.concat([buffer, chunk])
      const newline = buffer.indexOf(10)
      if (newline === -1) {
        return
      }
      if (newline !== buffer.length - 1) {
        socket.destroy()
        return
      }
      socket.removeAllListeners('data')
      socket.pause()
      clearTimeout(deadline)
      const request = dispatch(challenge, buffer.subarray(0, newline)).then(
        (reply) => {
          socket.end(`${JSON.stringify(reply ?? { ok: false })}\n`)
        },
        () => {
          socket.end('{"ok":false}\n')
        }
      )
      pending.add(request)
      const forget = () => pending.delete(request)
      void request.then(forget, forget)
    })
  })
  server.maxConnections = 16
  return Object.assign(server, {
    async closeAndDrain() {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()))
      })
      await Promise.allSettled(pending)
    }
  })
}
