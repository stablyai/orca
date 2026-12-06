import { isRecord, type IpynbOutputItem } from '../document/ipynb-parse'

const ATTACHMENT_PREFIX = 'attachment:'

/** The image an `attachment:<name>` source names in its markdown cell's own `attachments`. */
export function findIpynbAttachmentImage(
  src: string,
  attachments: Record<string, unknown> | undefined
): IpynbOutputItem | undefined {
  const name = decodeAttachmentName(src.slice(ATTACHMENT_PREFIX.length))
  const bundle = attachments && Object.hasOwn(attachments, name) ? attachments[name] : undefined
  if (!isRecord(bundle)) {
    return undefined
  }
  const image = Object.entries(bundle).find(([mime]) => mime.startsWith('image/'))
  return image ? { mime: image[0], value: image[1] } : undefined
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

/** True when both hold the same names, mimes and payload strings, so a reparse can keep the old. */
export function sameIpynbAttachments(
  a: Record<string, unknown> | undefined,
  b: Record<string, unknown> | undefined
): boolean {
  return sameEntries(a, b, (x, y) => sameEntries(x, y, samePayload))
}

function sameEntries(a: unknown, b: unknown, same: (x: unknown, y: unknown) => boolean): boolean {
  if (a === b) {
    return true
  }
  if (!isRecord(a) || !isRecord(b)) {
    return false
  }
  const keys = Object.keys(a)
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => Object.hasOwn(b, key) && same(a[key], b[key]))
  )
}

function samePayload(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, index) => item === b[index])
  }
  return a === b
}
