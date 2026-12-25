import { buildImageDataUri } from '../../../../../../shared/file-preview/image-data-uri'
import { isPlainRecord } from '../../../../../../shared/validation/plain-record'

const ATTACHMENT_PREFIX = 'attachment:'

function attachmentPayloadText(value: unknown): string | null {
  if (typeof value === 'string') {
    return value
  }
  // Why: a multiline payload missing a non-string line is corrupt; skip it for the next image/*.
  if (Array.isArray(value) && value.every((item) => typeof item === 'string')) {
    return value.join('')
  }
  return null
}

/** Resolves the first valid `image/*` data URI for `attachment:<name>` in its markdown cell. */
export function resolveIpynbAttachmentImageDataUri(
  src: string,
  attachments: Record<string, unknown> | undefined
): string | undefined {
  const name = decodeAttachmentName(src.slice(ATTACHMENT_PREFIX.length))
  const bundle = attachments && Object.hasOwn(attachments, name) ? attachments[name] : undefined
  if (!isPlainRecord(bundle)) {
    return undefined
  }
  for (const [mime, value] of Object.entries(bundle)) {
    if (!mime.toLowerCase().startsWith('image/')) {
      continue
    }
    const text = attachmentPayloadText(value)
    if (text === null) {
      continue
    }
    const dataUri = buildImageDataUri(mime, text)
    if (dataUri) {
      return dataUri
    }
  }
  return undefined
}

function decodeAttachmentName(name: string): string {
  try {
    return decodeURIComponent(name)
  } catch {
    return name
  }
}

export function isIpynbAttachmentSrc(src: string | undefined): src is string {
  return !!src?.toLowerCase().startsWith(ATTACHMENT_PREFIX)
}

/** True when both hold the same names, ordered mimes and payload strings, so a reparse can keep the old. */
export function sameIpynbAttachments(
  a: Record<string, unknown> | undefined,
  b: Record<string, unknown> | undefined
): boolean {
  return sameEntries(a, b, (x, y) => sameEntries(x, y, samePayload, true))
}

function sameEntries(
  a: unknown,
  b: unknown,
  same: (x: unknown, y: unknown) => boolean,
  orderSensitive = false
): boolean {
  if (a === b) {
    return true
  }
  if (!isPlainRecord(a) || !isPlainRecord(b)) {
    return false
  }
  const keysA = Object.keys(a)
  const keysB = Object.keys(b)
  if (keysA.length !== keysB.length) {
    return false
  }
  if (orderSensitive) {
    return keysA.every((key, index) => key === keysB[index] && same(a[key], b[key]))
  }
  return keysA.every((key) => Object.hasOwn(b, key) && same(a[key], b[key]))
}

function samePayload(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, index) => item === b[index])
  }
  return a === b
}
