import * as delim from './html-emphasis-delimiter'
import * as inline from './html-inline-elements'
import type { InlineLineBreaks } from './html-inline-elements'
import { finalizeMarks } from './html-mark-boundaries'
import { protectCodeBackticks, type BacktickRuns } from './markdown-code-span-boundaries'
import { encodeInlineText } from './markdown-escaping'
import { createFollowingBacktickRuns, hasMarkContent } from './markdown-following-backticks'
import { joinInlineLinks } from './markdown-inline-url-ends'
import { UNDERSCORE_DELIMITER_ATTRIBUTE } from './markdown-inline-render'

const PART_PLAIN = 0
const PART_OTHER = 1
const PART_OPEN_DELIM = 2
const PART_CLOSE_DELIM = 3
const PART_BREAK = 4
const PART_CODE = 5
const M_STRONG = 1
const M_PRESERVED = 2
const M_BLOCKED = 4

// `flags`: bit 1 = emphasis, bit 2 = brackets/backticks, bit 4 = all unmatched plain backticks, bit 8 = inside link, bit 16 = code label.
export function runInline(
  nodes: Iterable<Node>,
  breaks: InlineLineBreaks,
  flags = 0,
  extraRuns: BacktickRuns | null = null,
  sharedProbe: ((node: Node) => BacktickRuns | null) | null = null
): string {
  const encodeAll = (flags & 4) !== 0
  const checkPlain = encodeAll || breaks !== 'newline' || extraRuns !== null
  const parts: string[] = []
  const kinds: number[] = []
  let marks: number[] | null = null
  let paths: Map<number, number> | null = null
  let markKind: 'strong' | 'em' | 'strike' | null = null
  let code = '',
    text = '',
    ws = ''
  let hasPreservedUnder = false,
    hasPlainBacktick = false,
    hasBoundary = false,
    emitted = false,
    prevBlock = false,
    prevBreak = false,
    hasUnder = false,
    bsOdd = false
  let underDepth = 0,
    starDepth = 0,
    bsIdx = 0,
    firstIdx = -1,
    lastIdx = -1
  let runsProbe = sharedProbe
  const getProbe = () => (runsProbe ??= createFollowingBacktickRuns(extraRuns, nodes, breaks))

  const pushChunk = (chunk: string, kind: number) => {
    if (!chunk) {
      return
    }
    const idx = parts.length
    parts.push(chunk)
    kinds.push(kind)
    if (kind !== PART_OPEN_DELIM && kind !== PART_CLOSE_DELIM) {
      firstIdx = firstIdx === -1 ? idx : firstIdx
      lastIdx = idx
    }
  }

  const emitChunk = (md: string, block: boolean, endsBreak: boolean, kind: number) => {
    if (!block && !prevBlock) {
      pushChunk(ws, PART_PLAIN)
    } else if (emitted && !prevBreak) {
      pushChunk(inline.LINE_BREAK_TAG, PART_BREAK)
    }
    ws = ''
    hasPlainBacktick ||= kind === PART_PLAIN && md.includes('`')
    hasBoundary ||= kind === PART_CODE || kind === PART_OTHER
    pushChunk(md, kind)
    emitted = true
    prevBlock = block
    prevBreak = endsBreak
  }

  const hasOddBs = (): boolean => {
    if (parts.length !== bsIdx) {
      bsOdd = delim.oddTrailBs(parts, bsIdx, bsOdd)
      bsIdx = parts.length
    }
    return bsOdd
  }

  const flushText = () => {
    if (!text) {
      return
    }
    const raw = text.replace(/\u00a0/g, ' ')
    text = ''
    if (breaks !== 'newline' && /^[ \t\r\n]*$/.test(raw)) {
      ws += inline.oneLine(raw)
      return
    }
    // Before oneLine: the `&lt;br>` it writes is markup, not text to encode.
    const literal = encodeInlineText(raw, flags)
    let value = breaks === 'newline' ? literal : inline.oneLine(literal)
    if (underDepth > 0 && value.includes('_') && delim.hasRawUnder(value)) {
      hasUnder = true
    }
    if (starDepth > 0 && value.includes('*')) {
      value = inline.encodeStarRun(
        value,
        parts.at(-1) ?? '',
        kinds.at(-1) ?? PART_OTHER,
        markKind,
        ws.length > 0
      )
    }
    emitChunk(value, false, false, PART_PLAIN)
  }

  const flushCode = () => {
    if (code) {
      const md = inline.codeMarkdown(code)
      code = ''
      emitChunk(md, false, false, PART_CODE)
    }
  }
  const flushPending = () => {
    flushText()
    flushCode()
  }

  const emitMark = (kind: 'strong' | 'em' | 'strike', el: Element) => {
    if (code && !hasMarkContent(el, breaks === 'item')) {
      return
    }
    flushPending()
    const sPrevBlock = prevBlock
    const sEmitted = emitted
    const sPrevBreak = prevBreak
    const outerWs = ws
    const sUnder = hasUnder
    const sMark = markKind
    const sFirst = firstIdx
    const sLast = lastIdx
    const strong = kind === 'strong'
    const expUnder = kind === 'strike' ? null : strong ? '__' : '_'
    const preserved =
      expUnder !== null && el.getAttribute(UNDERSCORE_DELIMITER_ATTRIBUTE) === expUnder
    const blockSep = sPrevBlock && sEmitted && !sPrevBreak ? inline.LINE_BREAK_TAG : ''
    const oddBs = !outerWs && !blockSep && kind !== 'strike' && hasOddBs()
    // Save parity cache after `hasOddBs()` so discarded empty marks retain the scanned prefix parity.
    const sBsIdx = bsIdx
    const sBsOdd = bsOdd

    const preIdx = parts.length
    parts.push('', preserved ? expUnder : '')
    kinds.push(PART_PLAIN, PART_OPEN_DELIM)
    const openIdx = preIdx + 1

    ws = ''
    prevBlock = hasUnder = false
    firstIdx = lastIdx = -1
    markKind = kind
    const dUnder = preserved ? 1 : 0
    const dStar = !preserved && kind !== 'strike' ? 1 : 0
    underDepth += dUnder
    starDepth += dStar
    visit(el.childNodes)
    flushPending()
    pushChunk(ws, PART_PLAIN)
    ws = ''
    underDepth -= dUnder
    starDepth -= dStar
    const innerUnder = hasUnder
    const innerFirst = firstIdx
    const innerLast = lastIdx
    hasUnder = sUnder || innerUnder
    markKind = sMark

    const [lead, trail, fBody, lBody] = delim.trimEdges(
      parts,
      openIdx + 1,
      parts.length,
      breaks === 'newline' ? null : inline.LINE_BREAK_TAG
    )
    const hasBreak = (s: string) => s.includes('\n') || s.includes(inline.LINE_BREAK_TAG)
    if (fBody === -1) {
      if (!lead) {
        parts.length = kinds.length = preIdx
        ws = outerWs
        prevBlock = sPrevBlock
        firstIdx = sFirst
        lastIdx = sLast
        bsIdx = sBsIdx
        bsOdd = sBsOdd
        return
      }
      parts[preIdx] = (blockSep || outerWs) + lead
      kinds[preIdx] = hasBreak(parts[preIdx]!) ? PART_BREAK : PART_PLAIN
      parts.length = kinds.length = preIdx + 1
      bsIdx = Math.min(sBsIdx, preIdx)
      bsOdd = sBsOdd
      firstIdx = sFirst !== -1 ? sFirst : preIdx
      lastIdx = preIdx
      emitted = true
      prevBlock = false
      prevBreak = breaks === 'item' && delim.endsBreak(el)
      return
    }

    const markDelim = kind === 'strike' ? '~~' : preserved ? expUnder : strong ? '**' : '*'
    const needsBs = !blockSep && !outerWs && !lead && oddBs
    parts[preIdx] = blockSep && !lead ? blockSep : needsBs ? '\\' : `${blockSep || outerWs}${lead}`
    kinds[preIdx] = hasBreak(parts[preIdx]!) ? PART_BREAK : needsBs ? PART_OPEN_DELIM : PART_PLAIN
    parts[openIdx] = markDelim
    bsIdx = Math.min(bsIdx, preIdx)
    if (kind !== 'strike') {
      delim.escapeTrailBs(parts, fBody, lBody)
    }

    const closeIdx = parts.length
    pushChunk(markDelim, PART_CLOSE_DELIM)
    pushChunk(trail, hasBreak(trail) ? PART_BREAK : PART_PLAIN)
    const fIdx = innerFirst !== -1 && parts[innerFirst] ? innerFirst : fBody
    const lIdx = innerLast !== -1 && parts[innerLast] ? innerLast : lBody
    firstIdx = sFirst !== -1 ? sFirst : fIdx
    lastIdx = trail ? parts.length - 1 : lIdx
    hasPreservedUnder ||= preserved
    ;(marks ??= []).push(
      openIdx,
      closeIdx,
      (strong ? M_STRONG : 0) |
        (preserved ? M_PRESERVED : 0) |
        (preserved && innerUnder ? M_BLOCKED : 0),
      fIdx,
      lIdx
    )
    emitted = true
    prevBlock = false
    prevBreak = breaks === 'item' && delim.endsBreak(el)
  }

  const visit = (list: Iterable<Node>, inCode = false) => {
    for (const child of list) {
      if (inCode && (child.nodeType === Node.TEXT_NODE || child.nodeName === 'BR')) {
        code += inline.textContent(child).replace(/\r\n?|\n/g, ' ')
        continue
      }
      if (child.nodeType === Node.TEXT_NODE && child.textContent) {
        flushCode()
        text += inline.holdSpelledAngle(child, inline.textAfterBareUrl(child, parts))
      }
      if (!(child instanceof Element)) {
        continue
      }
      const tag = child.tagName.toLowerCase()
      const keepCode = inCode && tag !== 'img' && (tag !== 'a' || delim.isBareUrl(child))
      if (keepCode || (tag === 'code' && child.parentElement?.localName !== 'pre')) {
        flushText()
        visit(child.childNodes, true)
      } else if (tag === 'br') {
        flushPending()
        const newline = breaks === 'newline' || (breaks === 'item' && delim.isWrapBreak(child))
        emitChunk(newline ? '\n' : inline.LINE_BREAK_TAG, false, !newline, PART_BREAK)
      } else if (tag === 'img') {
        flushPending()
        emitChunk(inline.imgMd(child, (flags & 2) !== 0), false, false, PART_OTHER)
      } else if (tag === 'a') {
        flushPending()
        const [md, resetBsAt, addressSize] = inline.anchorMd(
          child,
          (labelFlags, runs) =>
            runInline(child.childNodes, breaks, labelFlags | 8 | (inCode ? 16 : 0), runs),
          breaks !== 'newline',
          () => getProbe()(child),
          parts,
          kinds,
          !ws && !(prevBlock && emitted && !prevBreak),
          hasOddBs
        )
        bsIdx = resetBsAt === -1 ? bsIdx : Math.min(bsIdx, resetBsAt)
        emitChunk(md, false, false, PART_OTHER)
        if (addressSize) {
          ;(paths ??= new Map()).set(parts.length - 1, addressSize)
        }
      } else if (breaks === 'cell' && (tag === 'li' || tag === 'th' || tag === 'td')) {
        // Keep code spans and literal backticks in one pass across nested cell boundaries.
        flushPending()
        prevBlock = true
        visit(child.childNodes)
        flushPending()
        prevBlock = true
      } else if (breaks === 'item' && (tag === 'p' || tag === 'div')) {
        const probe = encodeAll ? null : getProbe()
        const runs = probe ? probe(child) : extraRuns
        const md = runInline(child.childNodes, breaks, flags, runs, probe).trim()
        if (md) {
          flushPending()
          emitChunk(md, true, delim.endsBreak(child), PART_OTHER)
        }
      } else if (tag !== 'label') {
        const mk = inline.markTag(tag)
        if (mk) {
          emitMark(mk, child)
        } else {
          visit(child.childNodes)
        }
      }
    }
  }

  visit(nodes, (flags & 16) !== 0)
  flushPending()
  pushChunk(prevBlock ? '' : ws, PART_PLAIN)
  finalizeMarks(parts, kinds, marks, hasPreservedUnder, (flags & 8) === 0)
  if (hasPlainBacktick && (checkPlain || marks !== null || hasBoundary)) {
    protectCodeBackticks(parts, kinds, extraRuns, flags, breaks !== 'newline')
  }
  return joinInlineLinks(parts, kinds, paths)
}
