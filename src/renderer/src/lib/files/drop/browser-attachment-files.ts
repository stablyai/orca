import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'

// Browser Files lack paths; use claim tokens ending in the filename so path-based chips still display basename correctly.
const TOKEN_PREFIX = 'orca-browser-file:'

const heldFiles = new Map<string, File>()

/** A claim token stands only for bytes held in this renderer; it must never reach a host as text or a path. */
export function isBrowserAttachmentToken(path: string): boolean {
  return path.startsWith(TOKEN_PREFIX)
}

/** The file name a token was made for: the part after its id. */
export function browserAttachmentTokenName(token: string): string {
  return token.slice(token.indexOf('/', TOKEN_PREFIX.length) + 1)
}

/** Where a quoted reference opened at `from` closes, or -1; `\"` doesn't close a double-quoted one. */
function closingQuote(text: string, from: number, quote: string): number {
  if (quote === "'") {
    return text.indexOf("'", from)
  }
  for (let at = from; at < text.length; at += 1) {
    if (text[at] === '\\' && text[at + 1] === '"') {
      at += 1
    } else if (text[at] === '"') {
      return at
    }
  }
  return -1
}

/** Where a browser reference sits; `bare` unless a closing quote ended it (an unclosed one is bare). */
type BrowserReferenceSpan = { start: number; end: number; token: string; bare: boolean }

/**
 * Every `@` reference to a browser token, found by the token's own prefix rather than through ordinary `@`
 * spans, so no earlier `@`, quote or length limit can hide one. A quoted one ends at its closing quote; a
 * bare or unclosed one at the next whitespace, every character kept. One linear pass: the search resumes
 * past each reference, and a token inside another already makes the outer one count.
 */
function browserTokenReferences(text: string): BrowserReferenceSpan[] {
  const found: BrowserReferenceSpan[] = []
  // A quote with no close after one reference has none after any later one: never scan for it twice.
  const unclosed = new Set<string>()
  let from = 0
  let previousEnd = 0
  for (let at = text.indexOf(TOKEN_PREFIX); at !== -1; at = text.indexOf(TOKEN_PREFIX, from)) {
    const quote = text[at - 1] === '"' || text[at - 1] === "'" ? text[at - 1] : ''
    from = at + TOKEN_PREFIX.length
    const start = at - 1 - quote.length
    // An "@" inside the previous reference (a name ending in "@" right before its closing quote) opens nothing.
    if (text[start] !== '@' || start < previousEnd) {
      continue
    }
    const closed = quote && !unclosed.has(quote) ? closingQuote(text, at, quote) : -1
    if (quote && closed === -1) {
      unclosed.add(quote)
    }
    if (closed !== -1) {
      const path = text.slice(at, closed)
      from = closed + 1
      const token = quote === '"' ? path.replace(/\\"/g, '"') : path
      found.push({ start, end: from, token, bare: false })
      previousEnd = from
      continue
    }
    const whitespace = /\s/g
    whitespace.lastIndex = at
    from = whitespace.exec(text)?.index ?? text.length
    found.push({ start, end: from, token: text.slice(at, from), bare: true })
    previousEnd = from
  }
  return found
}

/**
 * `text` with each browser reference `replacement` answers for written as that instead; others stay. A bare
 * reference ending right against an enclosing quote (`@"draft @<token>"`) keeps that quote when only the
 * token without it is answered for: the answer replaces the token and the quote stays in the text.
 */
export function replaceBrowserAttachmentReferences(
  text: string,
  replacement: (token: string) => string | undefined
): string {
  let out = ''
  let kept = 0
  for (const { start, end, token, bare } of browserTokenReferences(text)) {
    let replaced = replacement(token)
    let until = end
    // Only a bare or unclosed reference can run into an enclosing quote; a closed one's quote is its own.
    if (replaced === undefined && bare && /["']$/.test(token)) {
      replaced = replacement(token.slice(0, -1))
      until = end - 1
    }
    if (replaced !== undefined) {
      out += text.slice(kept, start) + replaced
      kept = until
    }
  }
  return out + text.slice(kept)
}

/**
 * Tokens a submission carries, by position: image chips from attachments, references from text (quoted or
 * not, of any length). Every outbound guard reads tokens here, so none leaves as plain text.
 */
export function browserAttachmentTokensIn(input: {
  text: string
  attachments?: readonly { path: string }[]
}): { images: string[]; references: string[] } {
  const images = (input.attachments ?? []).map(({ path }) => path).filter(isBrowserAttachmentToken)
  return {
    images: [...new Set(images)],
    references: [...new Set(browserTokenReferences(input.text).map(({ token }) => token))]
  }
}

/** Each browser reference in `text` with whether it is bare (or unclosed), for callers that must tell a
 *  reference running into an enclosing quote from a closed quoted one. */
export function browserAttachmentReferencesIn(text: string): { token: string; bare: boolean }[] {
  return browserTokenReferences(text).map(({ token, bare }) => ({ token, bare }))
}

/** Tokens left in an outgoing body: image-ref paths and text references. Empty for every valid send. */
export function browserAttachmentTokensInBody(body: {
  blocks: readonly { type: string; text?: unknown; path?: unknown }[]
}): { images: string[]; references: string[] } {
  const text: string[] = []
  const attachments: { path: string }[] = []
  for (const block of body.blocks) {
    if (block.type === 'text' && typeof block.text === 'string') {
      text.push(block.text)
    } else if (block.type === 'image-ref' && typeof block.path === 'string') {
      attachments.push({ path: block.path })
    }
  }
  return browserAttachmentTokensIn({ text: text.join('\n'), attachments })
}

export function holdBrowserAttachmentFiles(files: readonly File[]): string[] {
  return files.map((file) => {
    const token = `${TOKEN_PREFIX}${createNonSecureContextUuid()}/${file.name}`
    heldFiles.set(token, file)
    return token
  })
}

export function takeBrowserAttachmentFile(token: string): File | null {
  const file = heldFiles.get(token) ?? null
  heldFiles.delete(token)
  return file
}

export function readBrowserAttachmentFile(token: string): File | null {
  return heldFiles.get(token) ?? null
}

/** Releases whatever an attach left unclaimed (refused, abandoned, failed); other paths are ignored. */
export function releaseBrowserAttachmentFiles(paths: readonly string[]): void {
  for (const path of paths) {
    heldFiles.delete(path)
  }
}
