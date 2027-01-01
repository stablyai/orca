// The RFC 5322 message a Gmail draft carries: plain-text body, optional attachments, and the
// threading headers that keep a reply in its conversation. Gmail fills in From and Date.
import { randomBytes } from 'node:crypto'
import { filePreviewForPath } from '#shared/file-preview/file-preview-kind'
import { mailboxAddress, withoutAddressComments } from '#shared/google/email-address-list'
import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import { GoogleToolError } from './google-api-client'

export type MimeAttachment = { name: string; type?: string; data: Buffer }

export type MimeDraft = {
  to: string[]
  cc: string[]
  bcc: string[]
  subject: string
  body: string
  inReplyTo?: string
  references?: string
  attachments: MimeAttachment[]
}

const ASCII = /^[\x20-\x7e]*$/

/** A header value with no line breaks: someone else's subject must not add headers. */
function oneLine(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim()
}

/** RFC 2047 encoded words, each under the 75-character limit, split between characters. */
export function encodeHeaderText(value: string): string {
  const text = oneLine(value)
  if (ASCII.test(text)) {
    return text
  }
  const words: string[] = []
  let chunk = ''
  for (const char of text) {
    if (Buffer.byteLength(chunk + char) > 45) {
      words.push(chunk)
      chunk = ''
    }
    chunk += char
  }
  words.push(chunk)
  return words.map((word) => `=?UTF-8?B?${Buffer.from(word).toString('base64')}?=`).join(' ')
}

const EMAIL = /^[^\s@<>(),;:"[\]]+@[^\s@<>(),;:"[\]]+\.[^\s@<>(),;:"[\]]+$/

/** "Sam Lee <sam@x.com>" or "sam@x.com" as one header address, the name encoded when needed. */
export function formatAddress(entry: string): string {
  const text = oneLine(entry)
  const clean = text.endsWith('>') ? text : withoutAddressComments(text).trim()
  const named = /^(.*)<([^<>]+)>$/.exec(clean)
  const email = (named?.[2] ?? clean).trim()
  if (!EMAIL.test(email)) {
    throw new GoogleToolError(
      `"${sliceAtCodeUnitLimit(text, 80)}" isn't an email address. \`orca contacts find <name>\` looks one up.`
    )
  }
  const name = named?.[1]
    ?.trim()
    .replace(/^"(.*)"$/, (_quoted, inner: string) => inner.replace(/\\(.)/g, '$1'))
  if (!name) {
    return email
  }
  return ASCII.test(name)
    ? `"${name.replace(/["\\]/g, '\\$&')}" <${email}>`
    : `${encodeHeaderText(name)} <${email}>`
}

/** The bare address of a header entry, lowercased, for comparing who is who. */
export function addressOf(entry: string): string {
  return mailboxAddress(entry) ?? entry.trim().toLowerCase()
}

function base64Lines(data: Buffer): string {
  return (data.toString('base64').match(/.{1,76}/g) ?? []).join('\r\n')
}

/** RFC 2231 extended-value octets. encodeURIComponent leaves characters RFC 2231 excludes from
 * attribute-char. */
function percentEncoded(text: string): string {
  return encodeURIComponent(text).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`
  )
}

/** Up to 60 bytes per segment, cut between characters: never inside a %XX escape or before a
 * UTF-8 continuation byte, so each segment decodes on its own. */
function continuationSegments(encoded: string): string[] {
  const segments: string[] = []
  for (let start = 0; start < encoded.length;) {
    let end = Math.min(start + 60, encoded.length)
    if (encoded[end - 1] === '%') {
      end -= 1
    } else if (encoded[end - 2] === '%') {
      end -= 2
    }
    while (/^%[89AB]/.test(encoded.slice(end, end + 2))) {
      end -= 3
    }
    segments.push(encoded.slice(start, end))
    start = end
  }
  return segments
}

/** One parameter when the header fits the 998-byte line limit; otherwise RFC 2231 continuations,
 * each on its own folded line. */
function contentDisposition(name: string): string {
  const clean = oneLine(name).replace(/[\\/]/g, '_')
  const encoded = `UTF-8''${percentEncoded(clean)}`
  const single = `Content-Disposition: attachment; ${
    ASCII.test(clean) ? `filename="${clean.replace(/["\\]/g, '\\$&')}"` : `filename*=${encoded}`
  }`
  if (single.length <= 998) {
    return single
  }
  return [
    'Content-Disposition: attachment',
    ...continuationSegments(encoded).map((segment, index) => `filename*${index}*=${segment}`)
  ].join(';\r\n ')
}

function mimeTypeOf(attachment: MimeAttachment): string {
  return (
    attachment.type ?? filePreviewForPath(attachment.name)?.mimeType ?? 'application/octet-stream'
  )
}

/** Fold at existing whitespace without splitting encoded words, addresses, or message IDs.
 * A token wider than the 76-byte target folds only when it would pass the 998-byte hard limit. */
function foldHeader(header: string): string {
  let result = ''
  let width = 0
  for (const [part] of header.matchAll(/[ \t]*[^ \t]+|[ \t]+$/g)) {
    const size = Buffer.byteLength(part)
    if (width + size > (size <= 76 ? 76 : 998)) {
      result += '\r\n'
      width = 0
    }
    result += part
    width += size
  }
  return result
}

/** Replaces only the outer headers that change; every other byte stays as Gmail gave it.
 * `savedBcc` is written back when the raw message leaves Bcc out. */
export function reviseMimeHeaders(
  raw: string,
  draft: Pick<MimeDraft, 'to' | 'cc' | 'bcc'> & { subject?: string },
  savedBcc: string[]
): Buffer {
  const message = Buffer.from(raw, 'base64url')
  // Latin-1 maps each byte to one character, so offsets and retained headers stay exact.
  const text = message.toString('latin1')
  const headerEnd = /(?:^|\n)(?=\r?\n)/.exec(text)
  if (!headerEnd) {
    throw new GoogleToolError('Google answered in a shape Orca does not understand.')
  }
  const bodyStart = headerEnd.index + headerEnd[0].length
  const newline = text[bodyStart] === '\r' ? '\r\n' : '\n'
  const fields = text.slice(0, bodyStart).split(/(?<=\n)(?![ \t])/)
  const nameOf = (field: string) => field.split(':', 1)[0].trim().toLowerCase()
  const hasBcc = fields.some((field) => nameOf(field) === 'bcc')
  const changes = new Map<string, string>()
  for (const [name, recipients] of [
    ['To', draft.to],
    ['Cc', draft.cc],
    ['Bcc', draft.bcc.length > 0 || hasBcc ? draft.bcc : savedBcc]
  ] as const) {
    if (recipients.length > 0) {
      changes.set(name.toLowerCase(), `${name}: ${recipients.map(formatAddress).join(', ')}`)
    }
  }
  if (draft.subject !== undefined) {
    changes.set('subject', `Subject: ${encodeHeaderText(draft.subject)}`)
  }
  const retained = fields.filter((field) => !changes.has(nameOf(field)))
  const edited = [...changes.values()].map(
    (field) => foldHeader(field).replaceAll('\r\n', newline) + newline
  )
  return Buffer.concat([
    Buffer.from(retained.join(''), 'latin1'),
    Buffer.from(edited.join('')),
    message.subarray(bodyStart)
  ])
}

export function buildMimeMessage(
  draft: MimeDraft,
  boundary = randomBytes(12).toString('hex')
): string {
  const headers = [
    ...(draft.to.length > 0 ? [`To: ${draft.to.map(formatAddress).join(', ')}`] : []),
    ...(draft.cc.length > 0 ? [`Cc: ${draft.cc.map(formatAddress).join(', ')}`] : []),
    ...(draft.bcc.length > 0 ? [`Bcc: ${draft.bcc.map(formatAddress).join(', ')}`] : []),
    `Subject: ${encodeHeaderText(draft.subject)}`,
    ...(draft.inReplyTo ? [`In-Reply-To: ${oneLine(draft.inReplyTo)}`] : []),
    ...(draft.references ? [`References: ${oneLine(draft.references)}`] : []),
    'MIME-Version: 1.0'
  ].map(foldHeader)
  const text = [
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    base64Lines(Buffer.from(draft.body.replace(/\r?\n/g, '\r\n')))
  ]
  if (draft.attachments.length === 0) {
    return [...headers, ...text].join('\r\n')
  }
  return [
    ...headers,
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    ...text,
    ...draft.attachments.flatMap((attachment) => [
      `--${boundary}`,
      `Content-Type: ${mimeTypeOf(attachment)}`,
      contentDisposition(attachment.name),
      'Content-Transfer-Encoding: base64',
      '',
      base64Lines(attachment.data)
    ]),
    `--${boundary}--`,
    ''
  ].join('\r\n')
}
