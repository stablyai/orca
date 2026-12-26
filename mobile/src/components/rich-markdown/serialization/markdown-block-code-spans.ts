import { createRawMarkdownCodeSpanScanner } from '../../../../../src/shared/markdown/markdown-code-span-runs'
import { oddBsAt } from './html-emphasis-delimiter'
import { flanking } from './markdown-emphasis-boundaries'
import { getDelimStream, type InlineDelimiterStream } from './markdown-inline-delimiters'
import {
  createParenCloseLookup,
  scanImg,
  scanLink,
  scanUrl,
  type SearchCursor
} from './markdown-inline-scanners'

function isWholeLinkLabel(label: string): boolean {
  const text = `[${label}](x)`
  const spans = createRawMarkdownCodeSpanScanner(text)
  const link = scanLink(text, 0, () => spans, createParenCloseLookup(text), null)[0]
  return link?.[0] === label.length + 1 && link[1] === text.length - 1
}

function escapeUnshieldedBrackets(label: string, offsets: number[]): string {
  const spans = createRawMarkdownCodeSpanScanner(label)
  const closeParenFor = createParenCloseLookup(label)
  let out = ''
  let pos = 0
  let oi = 0
  let delta = 0
  const advanceOffsets = (at: number, added: number) => {
    while (oi < offsets.length && offsets[oi]! <= at) {
      offsets[oi]! += delta
      oi++
    }
    delta += added
  }
  const emitBracket = (at: number, code: number) => {
    advanceOffsets(at, 4)
    out += `${label.slice(pos, at)}${code === 91 ? '&#91;' : '&#93;'}`
    pos = at + 1
  }
  for (let i = 0; i < label.length;) {
    const c = label.charCodeAt(i)
    if (c === 92) {
      const next = label.charCodeAt(i + 1)
      i += next === 92 || next === 91 || next === 93 ? 2 : 1
    } else if (c === 96) {
      const end = spans.findSpanEnd(i)
      i = end ?? i + 1
      if (end === null) {
        while (label.charCodeAt(i) === 96) {
          i++
        }
      }
    } else if (c === 33 && label.charCodeAt(i + 1) === 91) {
      let altEnd = i + 2
      while (
        altEnd < label.length &&
        label.charCodeAt(altEnd) !== 93 &&
        label.charCodeAt(altEnd) !== 91
      ) {
        const next = label.charCodeAt(altEnd) === 92 ? label.charCodeAt(altEnd + 1) : 0
        altEnd += next === 92 || next === 91 || next === 93 ? 2 : 1
      }
      const imgClose =
        label.charCodeAt(altEnd) === 93 && label.charCodeAt(altEnd + 1) === 40
          ? closeParenFor(altEnd + 1)
          : null
      if (imgClose !== null && imgClose > altEnd + 2) {
        i = imgClose + 1
      } else {
        emitBracket(i + 1, 91)
        i += 2
      }
    } else {
      if (c === 91 || c === 93) {
        emitBracket(i, c)
      }
      i++
    }
  }
  advanceOffsets(label.length, 0)
  const res = pos > 0 ? out + label.slice(pos) : label
  return oddBsAt(res, res.length) ? `${res.slice(0, -1)}&#92;` : res
}

function scanInlineTokens(
  text: string,
  allowLineBreaks: boolean,
  insideLink: boolean,
  onLink: (j: number, labelEnd: number, linkEnd: number) => void,
  onBacktick: (j: number, tokenEnd: number, spanEnd: number | null) => void
): void {
  let scanner: ReturnType<typeof createRawMarkdownCodeSpanScanner> | undefined
  const getCodeSpans = () => (scanner ??= createRawMarkdownCodeSpanScanner(text))
  const bracketCursor: SearchCursor = [-2, text.length]
  const closeParenFor = createParenCloseLookup(text)
  let failedCodeSpans: Set<number> | null = null
  let stream: InlineDelimiterStream | null = null
  let underscoreId = 0
  let lastWasBreak = false
  let lastIndex = 0
  const pattern = /https?:\/\//.test(text)
    ? allowLineBreaks
      ? /\\[\\*_[](?:\\[\\*_[])*|https?:\/\/|<[bB][rR][ \t]*\/?>|\*+|_+|~~+|!\[|\[|`+/g
      : /\\[\\*_[](?:\\[\\*_[])*|https?:\/\/|\*+|_+|~~+|!\[|\[|`+/g
    : /\\[\\*_[](?:\\[\\*_[])*|!\[|\[|`+/g
  for (let m = pattern.exec(text); m; m = pattern.exec(text)) {
    const token = m[0]
    const j = m.index
    const end = pattern.lastIndex
    const code0 = token.charCodeAt(0)
    if (code0 === 92 || code0 === 60) {
      lastWasBreak = code0 === 60
      lastIndex = end
    } else if (code0 === 42 || code0 === 95 || code0 === 126) {
      const ch = code0 === 42 ? '*' : code0 === 95 ? '_' : '~'
      if (ch !== '~' || token.length === 2 || token.length === 4) {
        const flank = flanking(text, j, end, ch, allowLineBreaks, j === lastIndex && lastWasBreak)
        if (flank === 0) {
          underscoreId += ch === '_' ? 1 : 0
        } else {
          stream ??= getDelimStream(text, allowLineBreaks)
          stream.delim(ch, j, end, (flank & 1) !== 0, (flank & 2) !== 0, underscoreId)
          lastWasBreak = false
          lastIndex = end
        }
      }
    } else if (code0 === 104) {
      pattern.lastIndex = lastIndex = scanUrl(
        text,
        end,
        stream?.open() ? (ch, s, e) => stream!.url(ch, s, e, underscoreId) : null
      )
      lastWasBreak = false
    } else if (code0 === 33) {
      const img = scanImg(text, j, bracketCursor, closeParenFor)
      if (img) {
        lastWasBreak = false
        pattern.lastIndex = lastIndex = img[1] + 1
      }
    } else if (code0 === 91) {
      const [link, crossed] = insideLink
        ? [null, null]
        : scanLink(text, j, getCodeSpans, closeParenFor, failedCodeSpans)
      if (link) {
        onLink(j, link[0], link[1])
        lastWasBreak = false
        pattern.lastIndex = lastIndex = link[1] + 1
      } else if (crossed) {
        failedCodeSpans ??= new Set()
        crossed.forEach((s) => failedCodeSpans!.add(s))
      }
    } else {
      const spanEnd = getCodeSpans().findSpanEnd(j)
      onBacktick(j, end, spanEnd)
      if (spanEnd !== null) {
        lastWasBreak = false
        pattern.lastIndex = lastIndex = spanEnd
      }
    }
  }
}

export function scanInlineCodeSpans(
  text: string,
  allowLineBreaks: boolean,
  onSpan: (start: number, end: number) => void,
  insideLink = false
): void {
  if (text.includes('`')) {
    scanInlineTokens(
      text,
      allowLineBreaks,
      insideLink,
      (j, labelEnd) =>
        scanInlineCodeSpans(
          text.slice(j + 1, labelEnd),
          allowLineBreaks,
          (s, e) => onSpan(j + 1 + s, j + 1 + e),
          true
        ),
      (j, _, spanEnd) => spanEnd !== null && onSpan(j, spanEnd)
    )
  }
}

export function protectWithOffsets(
  text: string,
  entityOffsets: number[],
  allowLineBreaks: boolean,
  insideLink: boolean,
  mode: 'offsets' | 'unmatched' | 'line-safe' = 'offsets'
): [string, number[]] {
  if ((mode === 'offsets' && entityOffsets.length === 0) || !text.includes('`')) {
    return [text, entityOffsets]
  }
  let current = text
  let offsets = entityOffsets
  // Cap passes so pathological nested distinct-length runs stay O(n); the final pass sweeps inner backticks too.
  for (let pass = 0; pass < 4; pass++) {
    let out = ''
    let pos = 0
    let oi = 0
    let delta = 0
    const nextOffsets: number[] = []
    let changed = false
    const pushOffsets = (limit: number, shift = delta) => {
      while (oi < offsets.length && offsets[oi]! < limit) {
        nextOffsets.push(offsets[oi]! + shift)
        oi++
      }
    }
    scanInlineTokens(
      current,
      allowLineBreaks,
      insideLink,
      (j, labelEnd, linkEnd) => {
        pushOffsets(j + 1)
        const labelOffsets: number[] = []
        while (oi < offsets.length && offsets[oi]! < labelEnd) {
          labelOffsets.push(offsets[oi]! - (j + 1))
          oi++
        }
        const label = current.slice(j + 1, labelEnd)
        if (labelOffsets.length === 0 && (mode === 'offsets' || !label.includes('`'))) {
          return
        }
        const [l1, o1] = protectWithOffsets(label, labelOffsets, allowLineBreaks, true, mode)
        const [safeLabel, safeOffsets] =
          mode === 'offsets' && pass === 3 && l1 !== label && l1.includes('`')
            ? protectWithOffsets(l1, o1, allowLineBreaks, true, 'unmatched')
            : [l1, o1]
        const finalLabel =
          safeLabel === label || isWholeLinkLabel(safeLabel)
            ? safeLabel
            : escapeUnshieldedBrackets(safeLabel, safeOffsets)
        for (const so of safeLabel === label ? labelOffsets : safeOffsets) {
          nextOffsets.push(j + 1 + delta + so)
        }
        if (safeLabel !== label) {
          out += current.slice(pos, j + 1) + finalLabel + current.slice(labelEnd, linkEnd + 1)
          pos = linkEnd + 1
          delta += finalLabel.length - label.length
          changed = true
        }
      },
      (j, end, spanEnd) => {
        const runLen = end - j
        if (spanEnd === null) {
          if (mode !== 'offsets') {
            pushOffsets(j)
            nextOffsets.push(j + delta)
            out += current.slice(pos, j) + '&#96;'.repeat(runLen)
            pos = end
            delta += 4 * runLen
            changed = true
          }
          return
        }
        if (mode === 'unmatched') {
          return
        }
        pushOffsets(j)
        const encloses = oi < offsets.length && offsets[oi]! < spanEnd
        if (!encloses && (mode !== 'line-safe' || !/[\r\n]/.test(current.slice(j, spanEnd)))) {
          return
        }
        const runEnd = j + runLen
        const replacement = '&#96;'.repeat(runLen)
        const added = 4 * runLen
        const middle = current.slice(runEnd, spanEnd - runLen)
        nextOffsets.push(j + delta)
        let body = middle
        let bdelta = 0
        if (pass === 3 && middle.includes('`')) {
          let bo = ''
          let bpos = 0
          for (let k = middle.indexOf('`'); k !== -1; k = middle.indexOf('`', k + 1)) {
            pushOffsets(runEnd + k, delta + added + bdelta)
            bo += `${middle.slice(bpos, k)}&#96;`
            nextOffsets.push(runEnd + k + delta + added + bdelta)
            bpos = k + 1
            bdelta += 4
          }
          body = bo + middle.slice(bpos)
        }
        pushOffsets(spanEnd, delta + added + bdelta)
        nextOffsets.push(j + delta + replacement.length + body.length)
        out += current.slice(pos, j) + replacement + body + replacement
        pos = spanEnd
        delta += 2 * added + bdelta
        changed = true
      }
    )
    if (!changed) {
      return [current, offsets]
    }
    pushOffsets(current.length)
    current = out + current.slice(pos)
    offsets = nextOffsets
    if (mode === 'unmatched') {
      break
    }
  }
  return [current, offsets]
}
