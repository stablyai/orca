import { readHeadTags } from './head-parser'

const MAX_TITLE_CHARS = 200
const MAX_DESCRIPTION_CHARS = 400

export type LinkPreviewPageMetadata = {
  headClosed: boolean
  title: string | null
  description: string | null
  siteName: string | null
  /** Absolute against the page that answered. */
  imageUrl: string | null
  /** As written in the page; may be relative or a data: URL. */
  iconHref: string
}

function readDecodedHead(body: Buffer, contentType: string): ReturnType<typeof readHeadTags> {
  const xhtml = contentType.split(';')[0].trim().toLowerCase() === 'application/xhtml+xml'
  const label = bomCharset(body) ?? charsetOf(contentType)
  // Reuse the default parse unless a meta tag declares a different encoding.
  const utf8 = label ? null : readHeadTags(body.toString('utf8'), xhtml)
  let decoder: TextDecoder
  try {
    decoder = new TextDecoder(label ?? metaCharset(utf8?.meta ?? []) ?? 'utf-8')
  } catch {
    decoder = new TextDecoder()
  }
  return utf8 && decoder.encoding === 'utf-8' ? utf8 : readHeadTags(decoder.decode(body), xhtml)
}

function bomCharset(body: Buffer): string | null {
  if (body[0] === 0xef && body[1] === 0xbb && body[2] === 0xbf) {
    return 'utf-8'
  }
  if (body[0] === 0xff && body[1] === 0xfe) {
    return 'utf-16le'
  }
  if (body[0] === 0xfe && body[1] === 0xff) {
    return 'utf-16be'
  }
  return null
}

function charsetOf(contentType: string): string | null {
  return /charset\s*=\s*["']?([^"';\s]+)/i.exec(contentType)?.[1] ?? null
}

function metaCharset(meta: Map<string, string>[]): string | null {
  for (const attributes of meta) {
    const charset =
      attributes.get('charset') ??
      (attributes.get('http-equiv')?.toLowerCase() === 'content-type'
        ? charsetOf(attributes.get('content') ?? '')
        : null)
    if (charset) {
      return charset.trim()
    }
  }
  return null
}

export function readLinkPreviewMetadata(
  body: Buffer,
  pageUrl: URL,
  contentType: string
): LinkPreviewPageMetadata {
  const tags = readDecodedHead(body, contentType)
  const meta = new Map<string, string>()
  for (const attributes of tags.meta) {
    const content = attributes.get('content')?.replace(/\s+/g, ' ').trim()
    if (!content) {
      continue
    }
    for (const key of [attributes.get('property'), attributes.get('name')]) {
      const name = key?.toLowerCase()
      if (name && !meta.has(name)) {
        meta.set(name, content)
      }
    }
  }
  const pick = (...names: string[]): string | null => {
    for (const name of names) {
      const text = meta.get(name)
      if (text) {
        return text
      }
    }
    return null
  }
  const title = pick('og:title', 'twitter:title') ?? tags.title
  const description = pick('og:description', 'twitter:description', 'description')
  const siteName = pick('og:site_name')
  let imageUrl: string | null = null
  for (const name of ['og:image', 'og:image:secure_url', 'twitter:image']) {
    const raw = meta.get(name)
    imageUrl = raw ? absoluteUrl(raw, pageUrl) : null
    if (imageUrl) {
      break
    }
  }
  return {
    headClosed: tags.closed,
    title: title && clamp(title, MAX_TITLE_CHARS),
    description: description && clamp(description, MAX_DESCRIPTION_CHARS),
    siteName: siteName && clamp(siteName, MAX_TITLE_CHARS),
    imageUrl,
    iconHref: tags.iconHref ?? '/favicon.ico'
  }
}

function clamp(text: string, maxChars: number): string {
  const chars = Array.from(text)
  if (chars.length <= maxChars) {
    return text
  }
  return `${chars
    .slice(0, maxChars - 1)
    .join('')
    .trimEnd()}…`
}

function absoluteUrl(href: string, base: URL): string | null {
  try {
    return new URL(href, base).href
  } catch {
    return null
  }
}
