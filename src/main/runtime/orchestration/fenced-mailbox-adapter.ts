import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import { chmodSync, lstatSync } from 'node:fs'
import { createServer } from 'node:net'
import { z } from 'zod'
import { dirname, isAbsolute } from 'node:path'
import type { FencedDispatchRecipient } from './db/messages/fenced-dispatch-mail'

// Backend must fence enqueue AND consumption and persist exact-operation replay atomically.
export type FencedMailboxBackend = {
  currentRecipient: (ids: {
    runId: string
    dispatchId: string
    handle: string
  }) => FencedDispatchRecipient | undefined
  enqueue: (request: {
    operationId: string
    actor: { issuer: string; subject: string; label: string }
    recipient: FencedDispatchRecipient
    body: string
  }) => { state: 'queued'; messageId: string } | { state: 'target_changed' }
}

const LIMIT = 32 * 1024
const TARGET_TTL = 120
const MAX_TARGETS = 2048
const DESCRIBE = z.strictObject({ version: z.literal(2), type: z.literal('describe') })
export const fencedMailboxBody = z.string().refine(
  (text) =>
    text.trim().length > 0 &&
    Buffer.byteLength(text) <= 4096 &&
    !Array.from(text).some((character) => {
      const code = character.charCodeAt(0)
      return (code < 32 && code !== 9 && code !== 10 && code !== 13) || (code >= 127 && code <= 159)
    })
)
const SEND = z.strictObject({
  version: z.literal(2),
  type: z.literal('send'),
  actor: z.strictObject({
    issuer: z
      .string()
      .min(1)
      .max(512)
      .refine((value) => !value.includes(String.fromCharCode(0))),
    subject: z
      .string()
      .min(1)
      .max(512)
      .refine((value) => !value.includes(String.fromCharCode(0)))
  }),
  operation: z.string().regex(/^[a-f0-9]{32}$/),
  target: z.string().regex(/^[a-f0-9]{32}$/),
  dispatch_id: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,80}$/)
    .optional(),
  message: fencedMailboxBody,
  expires: z.number().int(),
  proof: z.string().regex(/^[a-f0-9]{64}$/)
})

type Actor = z.infer<typeof SEND>['actor']
type AdapterOptions = {
  backend: FencedMailboxBackend
  key: Buffer
  actor: Actor
  canDelegate: (recipient: FencedDispatchRecipient) => boolean
  now?: () => number
}

export function createFencedMailboxAdapter(options: AdapterOptions) {
  if (options.key.length < 32) {
    throw new Error('A dedicated mailbox signing key is required.')
  }
  const key = Buffer.from(options.key)
  const actor = SEND.shape.actor.parse(options.actor)
  const now = options.now ?? (() => Math.floor(Date.now() / 1000))
  const targets = new Map<string, { recipient: FencedDispatchRecipient; expires: number }>()

  function publishTarget(ids: { runId: string; dispatchId: string; handle: string }) {
    const current = options.backend.currentRecipient(ids)
    if (!current || !options.canDelegate(current)) {
      return undefined
    }
    const recipient = Object.freeze({ ...current })
    const ref = createHmac('sha256', key)
      .update('orca-mailbox-target-v2\0')
      .update(JSON.stringify(recipient))
      .digest('hex')
      .slice(0, 32)
    const old = targets.get(ref)
    if (old && JSON.stringify(old.recipient) !== JSON.stringify(recipient)) {
      return undefined
    }
    const time = now()
    for (const [target, entry] of targets) {
      if (entry.expires <= time) {
        targets.delete(target)
      }
    }
    if (!targets.has(ref) && targets.size >= MAX_TARGETS) {
      return undefined
    }
    targets.set(ref, { recipient, expires: time + TARGET_TTL })
    return ref
  }

  function send(value: unknown) {
    const parsed = SEND.safeParse(value)
    if (!parsed.success) {
      return undefined
    }
    const req = parsed.data
    const time = now()
    if (
      req.actor.issuer !== actor.issuer ||
      req.actor.subject !== actor.subject ||
      req.expires < time ||
      req.expires > time + 10
    ) {
      return undefined
    }
    const digest = createHash('sha256').update(req.message).digest('hex')
    const payload = [
      req.dispatch_id ? 'orca-mailbox-dispatch-send-v2' : 'orca-mailbox-send-v2',
      actor.issuer,
      actor.subject,
      req.operation,
      req.target,
      req.expires.toString(),
      digest,
      ...(req.dispatch_id ? [req.dispatch_id] : [])
    ].join('\0')
    const expected = createHmac('sha256', key).update(payload).digest()
    if (!timingSafeEqual(expected, Buffer.from(req.proof, 'hex'))) {
      return undefined
    }
    const receipt = {
      version: 2,
      type: 'receipt',
      operation: req.operation,
      actor,
      target: req.target,
      ...(req.dispatch_id ? { dispatch_id: req.dispatch_id } : {})
    }
    const entry = targets.get(req.target)
    if (
      !entry ||
      entry.expires <= time ||
      (req.dispatch_id && entry.recipient.dispatchId !== req.dispatch_id)
    ) {
      return { ...receipt, state: 'target_changed' }
    }
    if (!options.canDelegate(entry.recipient)) {
      return undefined
    }
    try {
      const result = options.backend.enqueue({
        operationId: req.operation,
        actor: { ...actor, label: 'Alfredo' },
        recipient: entry.recipient,
        body: req.message
      })
      if (result.state === 'target_changed') {
        return { ...receipt, state: 'target_changed' }
      }
      return { ...receipt, state: 'queued', message_id: result.messageId }
    } catch {
      return undefined
    }
  }

  function listen(path: string) {
    if (process.platform === 'win32' || !isAbsolute(path)) {
      throw new Error('An absolute private Unix socket path is required.')
    }
    const parent = lstatSync(dirname(path))
    if (!parent.isDirectory() || parent.uid !== process.getuid?.() || parent.mode & 0o077) {
      throw new Error('The socket directory must be private and owned by the current user.')
    }
    const server = createServer((socket) => {
      let described = false
      let buffer = Buffer.alloc(0)
      socket.setTimeout(3000, () => socket.destroy())
      socket.on('error', () => socket.destroy())
      socket.on('data', (chunk: Buffer) => {
        if (buffer.length + chunk.length > LIMIT) {
          socket.destroy()
          return
        }
        buffer = Buffer.concat([buffer, chunk])
        const end = buffer.indexOf(10)
        if (end === -1) {
          return
        }
        if (end !== buffer.length - 1) {
          socket.destroy()
          return
        }
        try {
          const data: unknown = JSON.parse(
            new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, end))
          )
          buffer = Buffer.alloc(0)
          if (!described && DESCRIBE.safeParse(data).success) {
            described = true
            socket.write(
              `${JSON.stringify({
                version: 2,
                type: 'capabilities',
                capabilities: [
                  'delegated-actor',
                  'recipient-fence-at-enqueue',
                  'recipient-fence-at-consumption',
                  'durable-operation-id',
                  'signed-delegation',
                  'exact-dispatch'
                ]
              })}\n`
            )
            return
          }
          const receipt = described ? send(data) : undefined
          socket.removeAllListeners('data')
          if (receipt) {
            socket.end(`${JSON.stringify(receipt)}\n`)
          } else {
            socket.end()
          }
        } catch {
          socket.destroy()
        }
      })
    })
    server.maxConnections = 16
    server.listen(path, () => {
      try {
        chmodSync(path, 0o600)
      } catch (error) {
        server.close()
        server.emit('error', error)
      }
    })
    return server
  }

  return { publishTarget, listen }
}
