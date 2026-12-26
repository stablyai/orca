import type { Envelope, Permission, PublicationInput } from './types.js'

export class Fault extends Error {
  readonly status: number
  constructor(status: number, code: string) {
    super(code)
    this.status = status
  }
}

export function check(ok: unknown, status = 400, code = 'invalid_request'): asserts ok {
  if (!ok) throw new Fault(status, code)
}

function fields(value: unknown, names: string[]) {
  check(typeof value === 'object' && value !== null && !Array.isArray(value))
  check(Object.keys(value).every((key) => names.includes(key)))
  return value as Record<string, unknown>
}

function text(value: unknown, bytes: number, empty = false) {
  check(typeof value === 'string' && (empty || value.trim()) && !value.includes('\0'))
  check(value.isWellFormed() && Buffer.byteLength(value) <= bytes)
  return value
}

export function id(value: unknown) {
  check(typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value))
  return value
}

export function rights(values: string[]): Permission[] {
  check(values.length > 0 && values.every((v) => ['publish', 'send', 'receive'].includes(v)))
  return [...new Set(values)] as Permission[]
}

export function enrollment(value: unknown) {
  const { invite, deviceName } = fields(value, ['invite', 'deviceName'])
  return { invite: id(invite), deviceName: text(deviceName, 128) }
}

export function publications(value: unknown) {
  const input = fields(value, ['generation', 'publications'])
  const { generation } = input
  check(typeof generation === 'number' && Number.isSafeInteger(generation) && generation >= 1)
  check(Array.isArray(input.publications) && input.publications.length <= 64)
  const items = input.publications.map((raw): PublicationInput => {
    const p = fields(raw, ['localBotKey', 'displayName', 'description', 'allowFrom'])
    const allow = p.allowFrom === undefined ? [] : p.allowFrom
    check(allow === 'space' || (Array.isArray(allow) && allow.length <= 128))
    return {
      localBotKey: id(p.localBotKey),
      displayName: text(p.displayName, 128),
      description: text(p.description === undefined ? '' : p.description, 1024, true),
      allowFrom:
        allow === 'space'
          ? allow
          : allow.map((entry: unknown) =>
              typeof entry === 'string' && entry.startsWith('device:')
                ? 'device:' + id(entry.slice('device:'.length))
                : id(entry)
            )
    }
  })
  check(new Set(items.map((p) => p.localBotKey)).size === items.length)
  return { generation, items }
}

export function envelope(value: unknown): Envelope {
  const m = fields(value, [
    'v',
    'messageId',
    'rootChainId',
    'parentMessageId',
    'conversationId',
    'replyTo',
    'kind',
    'sourcePublicationId',
    'targetPublicationId',
    'subject',
    'body'
  ])
  const { kind } = m
  check(m.v === 1 && (kind === 'question' || kind === 'answer' || kind === 'decline'))
  check(
    kind === 'question'
      ? m.replyTo === undefined
      : m.replyTo !== undefined && m.parentMessageId !== undefined
  )
  return {
    v: 1,
    messageId: id(m.messageId),
    rootChainId: id(m.rootChainId),
    parentMessageId: m.parentMessageId === undefined ? undefined : id(m.parentMessageId),
    conversationId: id(m.conversationId),
    replyTo: m.replyTo === undefined ? undefined : id(m.replyTo),
    kind,
    sourcePublicationId: id(m.sourcePublicationId),
    targetPublicationId: id(m.targetPublicationId),
    subject: text(m.subject, 512, true),
    body: text(m.body, 16384)
  }
}

export function ackSeq(value: unknown) {
  const { serverSeq } = fields(value, ['serverSeq'])
  check(typeof serverSeq === 'number' && Number.isSafeInteger(serverSeq) && serverSeq > 0)
  return serverSeq
}

export function empty(value: unknown) {
  fields(value, [])
}

export function integer(value: string, min: number, max: number) {
  const n = Number(value)
  check(/^\d+$/.test(value) && Number.isSafeInteger(n) && n >= min && n <= max)
  return n
}
