import {
  endsBreak,
  escapeTrailBs,
  oddTrailBs,
  isWrapBreak,
  trimEdges
} from './html-emphasis-delimiter'
import {
  LINE_BREAK_TAG,
  codeMarkdown,
  encodeTextMarks,
  anchorMd,
  imgMd,
  markTag,
  oneLine,
  textContent,
  type InlineLineBreaks
} from './html-inline-elements'
import { finalizeMarks } from './html-mark-boundaries'
import { encodeLinkLabelText, encodeLiteralEntitiesOutsideCode } from './markdown-escaping'
import { UNDERSCORE_DELIMITER_ATTRIBUTE } from './markdown-inline-render'

const PART_PLAIN = 0
const PART_OTHER = 1
const PART_OPEN_DELIM = 2
const PART_CLOSE_DELIM = 3
const PART_BREAK = 4
const M_STRONG = 1
const M_PRESERVED = 2
const M_BLOCKED = 4

// Single-pass closure serializer: keeps all state in lexical locals (zero per-call state object).
// `spell` writes brackets as references, for a link label the reader would not take back as written.
export function runInline(nodes: Iterable<Node>, breaks: InlineLineBreaks, spell = false): string {
  const parts: string[] = []
  const kinds: number[] = []
  const openMarks: { openIdx: number; delim: string }[] = []
  let marks: number[] | null = null
  let markKind: 'strong' | 'em' | 'strike' | null = null
  let code = '',
    text = '',
    ws = ''
  let hasPreservedUnder = false,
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

  const pushChunk = (chunk: string, kind: number) => {
    if (!chunk) {
      return
    }
    const idx = parts.length
    parts.push(chunk)
    kinds.push(kind)
    if (kind !== PART_OPEN_DELIM && kind !== PART_CLOSE_DELIM) {
      if (firstIdx === -1) {
        firstIdx = idx
      }
      lastIdx = idx
    }
  }

  const emitChunk = (md: string, block: boolean, endsBreak: boolean, kind: number) => {
    if (block || prevBlock) {
      if (emitted && !prevBreak) {
        pushChunk(LINE_BREAK_TAG, PART_BREAK)
      }
    } else if (ws) {
      pushChunk(ws, PART_PLAIN)
    }
    ws = ''
    pushChunk(md, kind)
    emitted = true
    prevBlock = block
    prevBreak = endsBreak
  }

  const hasOddBs = (): boolean => {
    bsOdd = oddTrailBs(parts, bsIdx, bsOdd)
    bsIdx = parts.length
    return bsOdd
  }

  const flushText = () => {
    if (!text) {
      return
    }
    const raw = text.replace(/\u00a0/g, ' ')
    text = ''
    if (breaks === 'item' && /^[ \t\r\n]*$/.test(raw)) {
      ws += oneLine(raw)
      return
    }
    // Before oneLine: the `&lt;br>` it writes is markup, not text to encode.
    const literal = spell ? encodeLinkLabelText(raw) : encodeLiteralEntitiesOutsideCode(raw)
    let value = breaks === 'newline' ? literal : oneLine(literal)
    if (starDepth > 0 || underDepth > 0) {
      const [encoded, textUnder] = encodeTextMarks({
        value,
        parts,
        kinds,
        openMarks,
        starDepth,
        underDepth,
        markKind,
        hasWs: ws.length > 0
      })
      value = encoded
      hasUnder ||= textUnder
    }
    emitChunk(value, false, false, PART_PLAIN)
  }

  const flushCode = () => {
    if (code) {
      const md = codeMarkdown(code)
      code = ''
      emitChunk(md, false, false, PART_OTHER)
    }
  }
  const flushPending = () => {
    flushText()
    flushCode()
  }

  const emitMark = (kind: 'strong' | 'em' | 'strike', el: Element) => {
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
    const oddBs =
      !outerWs && !(sPrevBlock && sEmitted && !sPrevBreak) && kind !== 'strike' && hasOddBs()
    // Save parity cache after `hasOddBs()` so discarded empty marks retain the scanned prefix parity.
    const sBsIdx = bsIdx
    const sBsOdd = bsOdd
    const delim = kind === 'strike' ? '~~' : preserved ? expUnder : strong ? '**' : '*'

    const preIdx = parts.length
    parts.push('', preserved ? expUnder : '')
    kinds.push(PART_PLAIN, PART_OPEN_DELIM)
    const openIdx = preIdx + 1

    ws = ''
    prevBlock = hasUnder = false
    firstIdx = lastIdx = -1
    markKind = kind
    const stepDepth = (delta: 1 | -1) => {
      if (preserved) {
        underDepth += delta
      } else if (kind !== 'strike') {
        starDepth += delta
      }
    }
    stepDepth(1)
    openMarks.push({ openIdx, delim })
    visit(el.childNodes)
    flushPending()
    openMarks.pop()
    if (ws) {
      pushChunk(ws, PART_PLAIN)
      ws = ''
    }
    stepDepth(-1)
    const innerUnder = hasUnder
    const innerFirst = firstIdx
    const innerLast = lastIdx
    hasUnder = sUnder || innerUnder
    markKind = sMark

    const [lead, trail, fBody, lBody] = trimEdges(
      parts,
      openIdx + 1,
      parts.length,
      breaks === 'newline' ? null : LINE_BREAK_TAG
    )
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
      parts[preIdx] = (sPrevBlock && sEmitted && !sPrevBreak ? LINE_BREAK_TAG : outerWs) + lead
      parts.length = kinds.length = preIdx + 1
      bsIdx = Math.min(sBsIdx, preIdx)
      bsOdd = sBsOdd
      firstIdx = sFirst !== -1 ? sFirst : preIdx
      lastIdx = preIdx
      emitted = true
      prevBlock = false
      prevBreak = breaks === 'item' && endsBreak(el)
      return
    }

    const blockSep = sPrevBlock && sEmitted && !sPrevBreak ? LINE_BREAK_TAG : ''
    const needsBs = !blockSep && !outerWs && !lead && oddBs
    parts[preIdx] = blockSep && !lead ? blockSep : needsBs ? '\\' : `${blockSep || outerWs}${lead}`
    kinds[preIdx] = blockSep && !lead ? PART_BREAK : needsBs ? PART_OPEN_DELIM : PART_PLAIN
    parts[openIdx] = delim
    bsIdx = Math.min(bsIdx, preIdx)
    if (kind !== 'strike') {
      escapeTrailBs(parts, fBody, lBody)
    }

    const closeIdx = parts.length
    pushChunk(delim, PART_CLOSE_DELIM)
    if (trail) {
      pushChunk(trail, PART_PLAIN)
    }
    const fIdx = innerFirst !== -1 && parts[innerFirst] ? innerFirst : fBody
    const lIdx = innerLast !== -1 && parts[innerLast] ? innerLast : lBody
    firstIdx = sFirst !== -1 ? sFirst : fIdx
    lastIdx = trail ? parts.length - 1 : lIdx
    hasPreservedUnder ||= preserved
    const flags =
      (strong ? M_STRONG : 0) |
      (preserved ? M_PRESERVED : 0) |
      (preserved && innerUnder ? M_BLOCKED : 0)
    ;(marks ??= []).push(openIdx, closeIdx, flags, fIdx, lIdx)
    emitted = true
    prevBlock = false
    prevBreak = breaks === 'item' && endsBreak(el)
  }

  const visit = (list: Iterable<Node>) => {
    for (const child of list) {
      if (child.nodeType === Node.TEXT_NODE) {
        if (child.textContent) {
          flushCode()
          text += child.textContent
        }
        continue
      }
      if (!(child instanceof Element)) {
        continue
      }
      const tag = child.tagName.toLowerCase()
      if (
        tag === 'code' &&
        child.parentElement &&
        child.parentElement.tagName.toLowerCase() !== 'pre'
      ) {
        flushText()
        code += textContent(child).replace(/\n/g, ' ')
      } else if (tag === 'label') {
        continue
      } else if (tag === 'br') {
        flushPending()
        const wrap = breaks === 'item' && isWrapBreak(child)
        emitChunk(
          breaks === 'newline' || wrap ? '\n' : LINE_BREAK_TAG,
          false,
          breaks === 'item' && !wrap,
          PART_BREAK
        )
      } else if (tag === 'img') {
        flushPending()
        emitChunk(imgMd(child, spell), false, false, PART_OTHER)
      } else if (tag === 'a') {
        flushPending()
        const [md, resetBsAt] = anchorMd(
          child,
          (spell) => runInline(child.childNodes, breaks, spell),
          parts,
          kinds,
          !ws && !(prevBlock && emitted && !prevBreak),
          hasOddBs
        )
        if (resetBsAt !== -1) {
          bsIdx = Math.min(bsIdx, resetBsAt)
        }
        emitChunk(md, false, false, PART_OTHER)
      } else if (breaks === 'item' && (tag === 'p' || tag === 'div')) {
        const md = runInline(child.childNodes, breaks, spell).trim()
        if (md) {
          flushPending()
          emitChunk(md, true, endsBreak(child), PART_OTHER)
        }
      } else {
        const mk = markTag(tag)
        if (mk) {
          emitMark(mk, child)
        } else {
          visit(child.childNodes)
        }
      }
    }
  }

  visit(nodes)
  flushPending()
  if (ws && !prevBlock) {
    pushChunk(ws, PART_PLAIN)
  }
  if (marks) {
    finalizeMarks(parts, kinds, marks, hasPreservedUnder)
  }
  return parts.join('')
}
