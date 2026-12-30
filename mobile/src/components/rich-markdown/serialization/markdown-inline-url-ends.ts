import {
  createRawMarkdownCodeSpanScanner,
  type MarkdownCodeSpanScanner
} from '../../../../../src/shared/markdown/markdown-code-span-runs'
import { flanking } from './markdown-emphasis-boundaries'
import { getDelimStream, type InlineDelimiterStream } from './markdown-inline-delimiters'
import * as scan from './markdown-inline-scanners'

/** Whether the reader would take all of this text back as one link's label, with all of the address after it. */
export function readsAsLinkLabel(label: string, address = 'x'): boolean {
  const text = `[${label}](${address})`
  let codeSpans: MarkdownCodeSpanScanner | undefined
  const getCodeSpans = () => (codeSpans ??= createRawMarkdownCodeSpanScanner(text))
  const link = scan.scanLink(text, 0, getCodeSpans, scan.createParenCloseLookup(text), null)[0]
  return link?.[0] === label.length + 1 && link[1] === text.length - 1
}

const PART_PLAIN = 0

export function hasPlainUrl(parts: string[], kinds: number[], before: number): boolean {
  return parts.some(
    (part, i) =>
      i < before &&
      kinds[i] === PART_PLAIN &&
      (part.includes('://') ||
        (kinds[i + 1] === PART_PLAIN && parts[i + 1]!.startsWith('/') && /:\/?$/.test(part)))
  )
}

// An old path may contain Markdown escapes. Protect a newly adjacent closing parenthesis only when the reader would consume it.
export function joinInlineLinks(
  parts: string[],
  kinds: number[],
  paths: Map<number, number> | null
): string {
  const text = parts.join('')
  if (!paths) {
    return text
  }
  const close = scan.createParenCloseLookup(text)
  let end = 0
  let path = -1
  let literal = text.length
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!
    const start = end
    end += part.length
    if (literal < end) {
      const offset = literal - start
      const tail = part.slice(offset)
      const run = /^\S*/.exec(tail)![0]
      if (
        kinds[i] === PART_PLAIN &&
        !part.includes('`') &&
        !run.includes('(') &&
        /^(?:$|\s(?!\s*"))/.test(text.slice(literal + run.length))
      ) {
        parts[i] =
          `${part.slice(0, offset)}${run.replaceAll(')', '&#41;')}${tail.slice(run.length)}`
      } else {
        // Keep code, link and title syntax intact by separating the old target with an empty title.
        parts[path] = `${parts[path]!.slice(0, -1)} "")`
      }
      literal = text.length
    }
    const size = paths.get(i)
    if (size) {
      const at = close(end - size - 2)
      if (at !== null && at >= end && at < literal) {
        path = i
        literal = at
      }
    }
  }
  return path < 0 ? text : parts.join('')
}

function segEndFor(segEnds: number[], pos: number): number {
  let lo = 0,
    hi = segEnds.length - 1
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (segEnds[mid]! <= pos) {
      lo = mid + 1
    } else {
      hi = mid
    }
  }
  return segEnds[lo]!
}

// Single O(n) forward scan over all parts so bare URLs stop at emphasis delimiters opened in earlier chunks.
export function computeUrlEnds(
  parts: string[],
  partKinds: number[],
  insideLink: boolean,
  allowLineBreaks: boolean
): [Map<number, number>, number[]] {
  const offsets: number[] = []
  const segEnds: number[] = []
  let offset = 0
  for (let i = 0; i < parts.length; i++) {
    offsets.push(offset)
    offset += parts[i]!.length
    if (partKinds[i] === PART_PLAIN) {
      while (i + 1 < parts.length && partKinds[i + 1] === PART_PLAIN) {
        offsets.push(offset)
        offset += parts[++i]!.length
      }
    }
    segEnds.push(offset)
  }
  const full = parts.join('')
  const urlEnds = new Map<number, number>()
  const pattern = /\\[\\*_[](?:\\[\\*_[])*|https?:\/\/|<[bB][rR][ \t]*\/?>|\*+|_+|~~+|!\[|\[|`+/g
  let spans: MarkdownCodeSpanScanner | undefined
  const boundedSpans: MarkdownCodeSpanScanner = {
    findSpanEnd: (pos) => {
      const spanEnd = (spans ??= createRawMarkdownCodeSpanScanner(full)).findSpanEnd(pos)
      return spanEnd !== null && spanEnd <= segEndFor(segEnds, pos) ? spanEnd : null
    }
  }
  const getSpans = () => boundedSpans
  const bracketCursor: scan.SearchCursor = [-2, full.length]
  const closeParenFor = scan.createParenCloseLookup(full)
  let failed: Set<number> | null = null
  let stream: InlineDelimiterStream | null = null
  let underId = 0,
    lastIndex = 0,
    lastWasBreak = false
  const skip = (next: number) => {
    lastWasBreak = false
    pattern.lastIndex = lastIndex = next
  }
  for (let m = pattern.exec(full); m; m = pattern.exec(full)) {
    const j = m.index,
      end = pattern.lastIndex,
      code0 = m[0].charCodeAt(0)
    if (code0 === 92 || (code0 === 60 && allowLineBreaks)) {
      lastWasBreak = code0 === 60
      lastIndex = end
    } else if (code0 === 96) {
      const spanEnd = boundedSpans.findSpanEnd(j)
      if (spanEnd !== null) {
        skip(spanEnd)
      }
    } else if (code0 === 104) {
      const urlEnd = scan.scanUrl(
        full,
        end,
        stream?.open() ? (ch, s, e) => stream!.url(ch, s, e, underId) : null
      )
      urlEnds.set(j, urlEnd)
      skip(urlEnd)
    } else if (code0 === 33) {
      const img = scan.scanImg(full, j, bracketCursor, closeParenFor)
      if (img) {
        skip(img[1] + 1)
      }
    } else if (code0 === 91 && !insideLink) {
      const [link, crossed] = scan.scanLink(full, j, getSpans, closeParenFor, failed)
      if (link) {
        skip(link[1] + 1)
      } else if (crossed) {
        const set = (failed ??= new Set())
        crossed.forEach((s) => set.add(s))
      }
    } else if (code0 === 42 || code0 === 95 || code0 === 126) {
      if (code0 === 126 && m[0].length !== 2 && m[0].length !== 4) {
        continue
      }
      const ch: '*' | '_' | '~' = code0 === 42 ? '*' : code0 === 95 ? '_' : '~'
      const flank = flanking(full, j, end, ch, allowLineBreaks, j === lastIndex && lastWasBreak)
      if (flank === 0) {
        underId += ch === '_' ? 1 : 0
      } else {
        ;(stream ??= getDelimStream(full, allowLineBreaks)).delim(
          ch,
          j,
          end,
          (flank & 1) !== 0,
          (flank & 2) !== 0,
          underId
        )
        lastWasBreak = false
        lastIndex = end
      }
    }
  }
  return [urlEnds, offsets]
}
