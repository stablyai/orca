import {
  createRawMarkdownCodeSpanScanner,
  type MarkdownCodeSpanScanner
} from '../../../../../src/shared/markdown/markdown-code-span-runs'
import { edgeRun, nonEmpty } from './html-emphasis-delimiter'
import { flanking } from './markdown-emphasis-boundaries'
import { getDelimStream, type InlineDelimiterStream } from './markdown-inline-delimiters'
import {
  createParenCloseLookup,
  scanImg,
  scanLink,
  scanUrl,
  type SearchCursor
} from './markdown-inline-scanners'

const PART_PLAIN = 0
const PART_OTHER = 1
const PART_BREAK = 4
const PART_CODE = 5

export function recordBacktickRuns(text: string, out: Set<number>, isCode = false): void {
  let longest = 0
  for (let j = text.indexOf('`'); j !== -1; j = text.indexOf('`', j)) {
    let runEnd = j + 1
    while (text.charCodeAt(runEnd) === 96) {
      runEnd++
    }
    const len = runEnd - j
    out.add(len)
    longest = Math.max(longest, len)
    j = runEnd
  }
  if (isCode) {
    out.add(longest + 1)
  }
}

function encodeUnmatchedBackticks(
  p: string,
  seenRuns: Set<number> | null,
  insideLink: boolean
): string {
  let scanner: MarkdownCodeSpanScanner | undefined
  const getSpans = () => (scanner ??= createRawMarkdownCodeSpanScanner(p))
  let out = ''
  let pos = 0
  const handleRun = (j: number, runEnd: number): number => {
    const spanEnd = getSpans().findSpanEnd(j)
    if (spanEnd !== null) {
      if (seenRuns) {
        recordBacktickRuns(p.slice(j, spanEnd), seenRuns)
      }
      return spanEnd
    }
    const runLen = runEnd - j
    if (!seenRuns || seenRuns.has(runLen)) {
      out += p.slice(pos, j) + '&#96;'.repeat(runLen)
      pos = runEnd
    } else {
      seenRuns.add(runLen)
    }
    return runEnd
  }
  const hasOpaque = insideLink ? p.includes('![') : p.includes('://') || p.includes('[')
  if (!hasOpaque) {
    for (let j = p.indexOf('`'); j !== -1; j = p.indexOf('`', j)) {
      let runEnd = j + 1
      while (p.charCodeAt(runEnd) === 96) {
        runEnd++
      }
      j = handleRun(j, runEnd)
    }
    return pos > 0 ? out + p.slice(pos) : p
  }
  const bracketCursor: SearchCursor = [-2, p.length]
  const closeParenFor = createParenCloseLookup(p)
  let failed: Set<number> | null = null
  let stream: InlineDelimiterStream | null = null
  let underscoreId = 0
  const pattern = insideLink
    ? /\\[\\*_[](?:\\[\\*_[])*|!\[|`+/g
    : /https?:\/\//.test(p)
      ? /\\[\\*_[](?:\\[\\*_[])*|https?:\/\/|\*+|_+|~~+|!\[|\[|`+/g
      : /\\[\\*_[](?:\\[\\*_[])*|!\[|\[|`+/g
  for (let m = pattern.exec(p); m; m = pattern.exec(p)) {
    const token = m[0]
    const j = m.index
    const end = pattern.lastIndex
    const code0 = token.charCodeAt(0)
    if (code0 === 96 /* ` */) {
      pattern.lastIndex = handleRun(j, end)
    } else if (code0 === 42 || code0 === 95 || code0 === 126) {
      const ch: '*' | '_' | '~' = code0 === 42 ? '*' : code0 === 95 ? '_' : '~'
      if (ch === '~' && token.length !== 2 && token.length !== 4) {
        continue
      }
      const flank = flanking(p, j, end, ch, false, false)
      if (flank === 0) {
        if (ch === '_') {
          underscoreId++
        }
        continue
      }
      stream ??= getDelimStream(p, false)
      stream.delim(ch, j, end, (flank & 1) !== 0, (flank & 2) !== 0, underscoreId)
    } else if (code0 === 104 /* h: https?:// */) {
      const urlEnd = scanUrl(
        p,
        end,
        stream?.open() ? (ch, s, e) => stream!.url(ch, s, e, underscoreId) : null
      )
      if (seenRuns) {
        recordBacktickRuns(p.slice(j, urlEnd), seenRuns)
      }
      pattern.lastIndex = urlEnd
    } else if (code0 === 33 /* ! */) {
      const img = scanImg(p, j, bracketCursor, closeParenFor)
      if (img) {
        if (seenRuns) {
          recordBacktickRuns(p.slice(j, img[1] + 1), seenRuns)
        }
        pattern.lastIndex = img[1] + 1
      }
    } else if (code0 === 91 /* [ */) {
      const [link, crossed] = scanLink(p, j, getSpans, closeParenFor, failed)
      if (link) {
        // Only the destination is opaque; backticks inside the label still pair with outer text.
        const label = p.slice(j + 1, link[0])
        if (label.includes('`')) {
          const safe = encodeUnmatchedBackticks(label, seenRuns, true)
          if (safe !== label) {
            out += p.slice(pos, j + 1) + safe + p.slice(link[0], link[1] + 1)
            pos = link[1] + 1
          }
        }
        if (seenRuns) {
          recordBacktickRuns(p.slice(link[0], link[1] + 1), seenRuns)
        }
        pattern.lastIndex = link[1] + 1
      } else if (crossed) {
        failed ??= new Set()
        for (const s of crossed) {
          failed.add(s)
        }
      }
    }
  }
  return pos > 0 ? out + p.slice(pos) : p
}

// Encodes literal backtick runs in plain parts when touching inline code, unmatched before a later
// code/backtick chunk (or across a `<br />` break / encoded link), or matching `extraRuns` / `encodeAll`.
export function protectCodeBackticks(
  parts: string[],
  partKinds: number[],
  extraRuns: ReadonlySet<number> | null = null,
  encodeAll = false,
  insideLink = false
): void {
  let lastCode = -1
  let firstBreak = -1
  let lastPlainBacktick = -1
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i]!
    if (!p) {
      continue
    }
    const kind = partKinds[i]!
    if (kind === PART_CODE) {
      lastCode = i
      for (const dir of [-1, 1] as const) {
        const adj = nonEmpty(parts, i, dir)
        if (adj !== -1 && partKinds[adj] === PART_PLAIN) {
          const s = parts[adj]!
          const run = edgeRun(s, 96 /* ` */, dir === -1)
          if (run > 0) {
            parts[adj] =
              dir === -1
                ? s.slice(0, s.length - run) + '&#96;'.repeat(run)
                : '&#96;'.repeat(run) + s.slice(run)
          }
        }
      }
    } else if (kind === PART_OTHER) {
      if (p.includes('`')) {
        lastCode = i
      }
      if (p.includes('&#') && firstBreak === -1) {
        firstBreak = i
      }
    } else if (kind === PART_BREAK && p === '<br />') {
      if (firstBreak === -1) {
        firstBreak = i
      }
    } else if (kind === PART_PLAIN && p.includes('`')) {
      lastPlainBacktick = i
    }
  }
  if (firstBreak !== -1 && lastPlainBacktick > firstBreak && lastPlainBacktick > lastCode) {
    lastCode = lastPlainBacktick
  }
  const hasExternal = encodeAll || (extraRuns !== null && extraRuns.size > 0)
  const scanFrom = hasExternal ? parts.length - 1 : lastCode - 1
  if (scanFrom < 0) {
    return
  }
  const seenRuns = encodeAll ? null : new Set<number>(extraRuns ?? undefined)
  if (seenRuns && !hasExternal) {
    for (let i = parts.length - 1; i >= lastCode; i--) {
      if (parts[i]!.includes('`')) {
        recordBacktickRuns(parts[i]!, seenRuns)
      }
    }
  }
  for (let i = scanFrom; i >= 0; i--) {
    const p = parts[i]!
    if (!p.includes('`')) {
      continue
    }
    if (partKinds[i] !== PART_PLAIN) {
      if (seenRuns) {
        recordBacktickRuns(p, seenRuns)
      }
      continue
    }
    parts[i] = encodeUnmatchedBackticks(p, seenRuns, insideLink)
  }
}
