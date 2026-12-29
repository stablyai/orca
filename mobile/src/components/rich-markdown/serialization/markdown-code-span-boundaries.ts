import {
  createRawMarkdownCodeSpanScanner,
  type MarkdownCodeSpanScanner
} from '../../../../../src/shared/markdown/markdown-code-span-runs'
import { edgeRun, nonEmpty } from './html-emphasis-delimiter'
import * as scan from './markdown-inline-scanners'
import { computeUrlEnds } from './markdown-inline-url-ends'

const PART_PLAIN = 0
const PART_OTHER = 1
const PART_CODE = 5

export function endsWithUrl(parts: string[], kinds: number[], active: number[], from: number) {
  const chunks: string[] = []
  for (let k = from; k >= 0 && kinds[active[k]!] === PART_PLAIN; k--) {
    const s = parts[active[k]!]!
    let i = s.length
    while (i > 0 && !/\s/.test(s[i - 1]!)) {
      i--
    }
    chunks.push(s.slice(i))
    if (i > 0) {
      break
    }
  }
  const tail = chunks.length === 1 ? chunks[0]! : chunks.toReversed().join('')
  return tail.includes('http://') || tail.includes('https://')
}

export type BacktickRuns = Pick<ReadonlySet<number>, 'has'>
type RecordedRuns = Pick<Set<number>, 'add' | 'has'>

// Each label only adds its own runs. Copying every later length for every link can be superlinear.
export function backtickRuns(
  inherited: BacktickRuns | null,
  local = new Set<number>()
): RecordedRuns {
  return inherited
    ? { add: (n) => local.add(n), has: (n) => local.has(n) || inherited.has(n) }
    : local
}

export function recordBacktickRuns(text: string, out: RecordedRuns, isCode = false): void {
  let longest = 0
  for (const [run] of text.matchAll(/`+/g)) {
    out.add(run.length)
    longest = Math.max(longest, run.length)
  }
  if (isCode) {
    out.add(longest + 1)
  }
}

function encodeMatchingBackticks(text: string, seenRuns: RecordedRuns): string {
  return text.replace(/`+/g, (run) => {
    if (seenRuns.has(run.length)) {
      return '&#96;'.repeat(run.length)
    }
    seenRuns.add(run.length)
    return run
  })
}

function encodeUnmatchedBackticks(
  p: string,
  seenRuns: RecordedRuns,
  insideLink: boolean,
  baseOffset = 0,
  urlEnds: Map<number, number> | null = null,
  skipPrefix = 0
): string {
  let scanner: MarkdownCodeSpanScanner | undefined
  const getSpans = () => (scanner ??= createRawMarkdownCodeSpanScanner(p))
  let out = ''
  let pos = 0
  const handleUrl = (start: number, urlEnd: number) => {
    const rawUrl = p.slice(start, urlEnd)
    if (!rawUrl.includes('`')) {
      return
    }
    if (insideLink) {
      const safeUrl = encodeMatchingBackticks(rawUrl, seenRuns)
      if (safeUrl !== rawUrl) {
        out += `${p.slice(pos, start)}${safeUrl}`
        pos = urlEnd
      }
    } else {
      recordBacktickRuns(rawUrl, seenRuns)
    }
  }
  if (skipPrefix > 0) {
    handleUrl(0, skipPrefix)
  }
  const handleRun = (j: number, runEnd: number): number => {
    const spanEnd = getSpans().findSpanEnd(j)
    if (spanEnd !== null) {
      recordBacktickRuns(p.slice(j, spanEnd), seenRuns)
      return spanEnd
    }
    const runLen = runEnd - j
    if (seenRuns.has(runLen)) {
      out += `${p.slice(pos, j)}${'&#96;'.repeat(runLen)}`
      pos = runEnd
    } else {
      seenRuns.add(runLen)
    }
    return runEnd
  }
  if (!p.includes('://', skipPrefix) && !p.includes(insideLink ? '![' : '[', skipPrefix)) {
    for (let j = p.indexOf('`', skipPrefix); j !== -1; j = p.indexOf('`', j)) {
      let runEnd = j + 1
      while (p.charCodeAt(runEnd) === 96) {
        runEnd++
      }
      j = handleRun(j, runEnd)
    }
    return pos > 0 ? out + p.slice(pos) : p
  }
  const bracketCursor: scan.SearchCursor = [-2, p.length]
  const closeParenFor = scan.createParenCloseLookup(p)
  let failed: Set<number> | null = null
  const pattern = insideLink
    ? /\\[\\*_[](?:\\[\\*_[])*|https?:\/\/|!\[|`+/g
    : /\\[\\*_[](?:\\[\\*_[])*|https?:\/\/|!\[|\[|`+/g
  pattern.lastIndex = skipPrefix
  for (let m = pattern.exec(p); m; m = pattern.exec(p)) {
    const j = m.index
    const end = pattern.lastIndex
    const code0 = m[0].charCodeAt(0)
    if (code0 === 96) {
      pattern.lastIndex = handleRun(j, end)
    } else if (code0 === 104) {
      const pre = urlEnds?.get(baseOffset + j)
      const urlEnd =
        pre !== undefined
          ? Math.min(p.length, Math.max(end, pre - baseOffset))
          : scan.scanUrl(p, end, null)
      handleUrl(j, urlEnd)
      pattern.lastIndex = urlEnd
    } else if (code0 === 33) {
      const img = scan.scanImg(p, j, bracketCursor, closeParenFor)
      if (img) {
        recordBacktickRuns(p.slice(j, img[1] + 1), seenRuns)
        pattern.lastIndex = img[1] + 1
      }
    } else if (code0 === 91) {
      const [link, crossed] = scan.scanLink(p, j, getSpans, closeParenFor, failed)
      if (link) {
        const label = p.slice(j + 1, link[0])
        if (label.includes('`')) {
          const safe = encodeUnmatchedBackticks(label, seenRuns, true)
          if (safe !== label) {
            out += `${p.slice(pos, j + 1)}${safe}${p.slice(link[0], link[1] + 1)}`
            pos = link[1] + 1
          }
        }
        recordBacktickRuns(p.slice(link[0], link[1] + 1), seenRuns)
        pattern.lastIndex = link[1] + 1
      } else if (crossed) {
        const set = (failed ??= new Set())
        crossed.forEach((s) => set.add(s))
      }
    }
  }
  return pos > 0 ? out + p.slice(pos) : p
}

function plainRunStart(partKinds: number[], endIdx: number): number {
  let start = endIdx
  while (start > 0 && partKinds[start - 1] === PART_PLAIN) {
    start--
  }
  return start
}

function writeBackPlainRun(parts: string[], start: number, end: number, encoded: string): void {
  let ePos = 0
  for (let k = start; k <= end; k++) {
    const orig = parts[k]!
    if (!orig) {
      continue
    }
    const chunkStart = ePos
    for (let c = 0; c < orig.length; c++) {
      ePos += orig.charCodeAt(c) === 96 && encoded.startsWith('&#96;', ePos) ? 5 : 1
    }
    parts[k] = encoded.slice(chunkStart, ePos)
  }
}

// Encodes literal backtick runs in plain parts when touching inline code, unmatched before a later
// code/backtick chunk (or across a line break / encoded link), or matching `extraRuns` / `scanAll`.
export function protectCodeBackticks(
  parts: string[],
  partKinds: number[],
  extraRuns: BacktickRuns | null = null,
  flags = 0,
  allowLineBreaks = false
): void {
  const scanAll = (flags & 4) !== 0
  const insideLink = (flags & 8) !== 0
  let lastCode = -1
  let firstBreak = -1
  let lastPlainBacktick = -1
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i]!
    if (!p) {
      continue
    }
    const kind = partKinds[i]!
    if (kind !== PART_PLAIN && firstBreak === -1) {
      firstBreak = i
    }
    if (kind === PART_CODE) {
      lastCode = i
      for (const dir of [-1, 1] as const) {
        const adj = nonEmpty(parts, i, dir)
        if (adj !== -1 && partKinds[adj] === PART_PLAIN) {
          const s = parts[adj]!
          const run = edgeRun(s, 96, dir === -1)
          if (run > 0) {
            parts[adj] =
              dir === -1
                ? `${s.slice(0, s.length - run)}${'&#96;'.repeat(run)}`
                : `${'&#96;'.repeat(run)}${s.slice(run)}`
          }
        }
      }
    } else if (kind === PART_OTHER && p.includes('`')) {
      lastCode = i
    } else if (kind === PART_PLAIN && p.includes('`')) {
      lastPlainBacktick = i
    }
  }
  if (firstBreak !== -1 && lastPlainBacktick > firstBreak && lastPlainBacktick > lastCode) {
    lastCode = plainRunStart(partKinds, lastPlainBacktick)
  }
  const hasExternal = scanAll || extraRuns !== null
  const scanFrom = hasExternal ? parts.length - 1 : lastCode - 1
  if (scanFrom < 0) {
    return
  }
  let urlEnds: Map<number, number> | null = null
  let partOffsets: number[] | null = null
  let urlEntries: [number, number][] | null = null
  let uIdx = -1
  if (
    parts.some((p, idx) => idx <= scanFrom && p.includes(':')) &&
    /https?:\/\//.test(parts.slice(0, scanFrom + 1).join(''))
  ) {
    ;[urlEnds, partOffsets] = computeUrlEnds(parts, partKinds, insideLink, allowLineBreaks)
    urlEntries = Array.from(urlEnds)
    uIdx = urlEntries.length - 1
  }
  const seenRuns = backtickRuns(extraRuns)
  for (let i = parts.length - 1; i >= 0; i--) {
    if (partKinds[i] !== PART_PLAIN) {
      if (parts[i]!.includes('`')) {
        recordBacktickRuns(parts[i]!, seenRuns)
      }
      continue
    }
    const s = plainRunStart(partKinds, i)
    const joined = s === i ? parts[i]! : parts.slice(s, i + 1).join('')
    if (joined.includes('`')) {
      if (i > scanFrom) {
        recordBacktickRuns(joined, seenRuns)
      } else {
        const baseOffset = partOffsets?.[s] ?? 0
        let skipPrefix = 0
        if (urlEntries) {
          while (uIdx >= 0 && urlEntries[uIdx]![0] >= baseOffset) {
            uIdx--
          }
          if (uIdx >= 0 && urlEntries[uIdx]![1] > baseOffset) {
            skipPrefix = Math.min(joined.length, urlEntries[uIdx]![1] - baseOffset)
          }
        }
        const encoded = encodeUnmatchedBackticks(
          joined,
          seenRuns,
          insideLink,
          baseOffset,
          urlEnds,
          skipPrefix
        )
        if (encoded !== joined) {
          if (s === i) {
            parts[i] = encoded
          } else {
            writeBackPlainRun(parts, s, i, encoded)
          }
        }
      }
    }
    i = s
  }
}
