import * as z from 'zod'

export const SECRET_KEY_VERB = 'native.terminal.secret'
const id = z.string().regex(/^custom-[0-9]{1,20}$/)

export const secretKeyParams = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('available') }),
  z.strictObject({
    action: z.literal('store'),
    id,
    value: z.string().min(1).max(16384),
    label: z.string().min(1).max(512)
  }),
  z.strictObject({ action: z.literal('delete'), id }),
  z.strictObject({
    action: z.literal('authorize'),
    id,
    terminal: z.string().min(1).max(4096),
    executionHost: z.templateLiteral(['runtime:', z.string().min(1)]).nullable()
  }),
  z.strictObject({ action: z.literal('validate'), ticket: z.number().int() }),
  z.strictObject({ action: z.literal('commit'), ticket: z.number().int() }),
  z.strictObject({ action: z.literal('cancel'), ticket: z.number().int() })
])
export type SecretKeyRequest = z.infer<typeof secretKeyParams>
export const secretKeyError = z.enum([
  'ERR_RELAY_UNSUPPORTED',
  'ERR_AUTH_UNAVAILABLE',
  'ERR_AUTH_CANCELLED',
  'ERR_AUTH_FAILED',
  'ERR_SECRET_MISSING',
  'ERR_SECRET_INVALIDATED',
  'ERR_SECRET_FAILED',
  'ERR_SEND_FAILED'
])
export const secretKeyResult = z.discriminatedUnion('ok', [
  z.strictObject({ ok: z.literal(true), ticket: z.number().int().optional() }),
  z.strictObject({ ok: z.literal(false), code: secretKeyError })
])
