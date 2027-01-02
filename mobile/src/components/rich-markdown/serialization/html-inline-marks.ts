import * as delim from './html-emphasis-delimiter'
import * as inline from './html-inline-elements'
import type { InlineLineBreaks } from './html-inline-elements'
import { InlineOutput, type MarkKind } from './html-inline-output'
import { finalizeMarks } from './html-mark-boundaries'
import { protectCodeBackticks, type BacktickRuns } from './markdown-code-span-boundaries'
import { encodeInlineText } from './markdown-escaping'
import { createFollowingBacktickRuns, hasMarkContent } from './markdown-following-backticks'
import { joinInlineLinks } from './markdown-inline-url-ends'
import { UNDERSCORE_DELIMITER_ATTRIBUTE } from './markdown-inline-render'

const PART_PLAIN = 0
const PART_OTHER = 1
const PART_CODE = 5
// Bits of `flags`; bit 1 encodes emphasis.
const ENCODE_BRACKETS = 2
const ENCODE_BACKTICKS = 4
const IN_LINK = 8
const IN_CODE = 16

/** What the marks around the current text ask of it. */
type MarkScope = {
  kind: MarkKind | null
  inUnderscores: boolean
  inStars: boolean
  /** A `_` was written that could close a mark delimited by underscores. */
  hasUnderscore: boolean
}

export function runInline(
  nodes: Iterable<Node>,
  breaks: InlineLineBreaks,
  flags = 0,
  extraRuns: BacktickRuns | null = null,
  sharedProbe: ((node: Node) => BacktickRuns | null) | null = null
): string {
  const output = new InlineOutput(breaks)
  const { parts, kinds } = output
  let scope: MarkScope = {
    kind: null,
    inUnderscores: false,
    inStars: false,
    hasUnderscore: false
  }
  // Text and code collect across nodes; at most one of them is waiting to be written.
  let text = ''
  let code = ''
  let paths: Map<number, number> | null = null
  let runsProbe = sharedProbe
  const getProbe = () => (runsProbe ??= createFollowingBacktickRuns(extraRuns, nodes, breaks))

  const flushText = () => {
    if (!text) {
      return
    }
    const raw = text.replace(/\u00a0/g, ' ')
    text = ''
    if (breaks !== 'newline' && /^[ \t\r\n]*$/.test(raw)) {
      output.addSpace(inline.oneLine(raw))
      return
    }
    // Before oneLine: the `&lt;br>` it writes is markup, not text to encode.
    const literal = encodeInlineText(raw, flags)
    let value = breaks === 'newline' ? literal : inline.oneLine(literal)
    if (scope.inUnderscores && value.includes('_') && delim.hasRawUnder(value)) {
      scope.hasUnderscore = true
    }
    if (scope.inStars && value.includes('*')) {
      value = inline.encodeStarRun(
        value,
        parts.at(-1) ?? '',
        kinds.at(-1) ?? PART_OTHER,
        scope.kind,
        output.hasSpace()
      )
    }
    output.write(value, PART_PLAIN)
  }

  const flushCode = () => {
    if (code) {
      const md = inline.codeMarkdown(code)
      code = ''
      output.write(md, PART_CODE)
    }
  }
  const flushPending = () => {
    flushText()
    flushCode()
  }

  const writeMark = (kind: MarkKind, el: Element) => {
    if (code && !hasMarkContent(el, breaks === 'item')) {
      return
    }
    flushPending()
    const spelled = kind === 'strike' ? null : kind === 'strong' ? '__' : '_'
    const underscores = el.getAttribute(UNDERSCORE_DELIMITER_ATTRIBUTE) === spelled ? spelled : null
    const mark = output.openMark(kind, underscores)
    const outer = scope
    scope = {
      kind,
      inUnderscores: outer.inUnderscores || underscores !== null,
      inStars: outer.inStars || (underscores === null && kind !== 'strike'),
      hasUnderscore: false
    }
    visit(el.childNodes)
    flushPending()
    output.closeMark(mark, el, scope.hasUnderscore)
    outer.hasUnderscore ||= scope.hasUnderscore
    scope = outer
  }

  const writeLink = (el: Element, inCode: boolean) => {
    const labelFlags = IN_LINK | (inCode ? IN_CODE : 0)
    const [md, rewritten, addressSize] = inline.anchorMd(
      el,
      (extra, runs) => runInline(el.childNodes, breaks, extra | labelFlags, runs),
      breaks !== 'newline',
      () => getProbe()(el),
      parts,
      kinds,
      output.touchesLast(),
      output.hasOddBackslash
    )
    if (rewritten !== -1) {
      output.rescanFrom(rewritten)
    }
    output.write(md, PART_OTHER)
    if (addressSize) {
      ;(paths ??= new Map()).set(parts.length - 1, addressSize)
    }
  }

  const writeItemBlock = (el: Element) => {
    const probe = flags & ENCODE_BACKTICKS ? null : getProbe()
    const runs = probe ? probe(el) : extraRuns
    const md = runInline(el.childNodes, breaks, flags, runs, probe).trim()
    if (md) {
      flushPending()
      output.writeBlock(md, delim.endsBreak(el))
    }
  }

  const visitElement = (el: Element, inCode: boolean) => {
    const tag = el.tagName.toLowerCase()
    const keepCode = inCode && tag !== 'img' && (tag !== 'a' || delim.isBareUrl(el))
    if (keepCode || (tag === 'code' && el.parentElement?.localName !== 'pre')) {
      flushText()
      visit(el.childNodes, true)
    } else if (tag === 'br') {
      flushPending()
      output.writeBreak(!(breaks === 'newline' || (breaks === 'item' && delim.isWrapBreak(el))))
    } else if (tag === 'img') {
      flushPending()
      output.write(inline.imgMd(el, (flags & ENCODE_BRACKETS) !== 0), PART_OTHER)
    } else if (tag === 'a') {
      flushPending()
      writeLink(el, inCode)
    } else if (breaks === 'cell' && (tag === 'li' || tag === 'th' || tag === 'td')) {
      // Keep code spans and literal backticks in one pass across nested cell boundaries.
      flushPending()
      output.endBlock()
      visit(el.childNodes)
      flushPending()
      output.endBlock()
    } else if (breaks === 'item' && (tag === 'p' || tag === 'div')) {
      writeItemBlock(el)
    } else if (tag !== 'label') {
      const kind = inline.markTag(tag)
      if (kind) {
        writeMark(kind, el)
      } else {
        visit(el.childNodes)
      }
    }
  }

  const visit = (list: Iterable<Node>, inCode = false) => {
    for (const child of list) {
      if (inCode && (child.nodeType === Node.TEXT_NODE || child.nodeName === 'BR')) {
        code += inline.textContent(child).replace(/\r\n?|\n/g, ' ')
      } else if (child instanceof Element) {
        visitElement(child, inCode)
      } else if (child.nodeType === Node.TEXT_NODE && child.textContent) {
        flushCode()
        text += inline.holdSpelledAngle(child, inline.textAfterBareUrl(child, parts))
      }
    }
  }

  visit(nodes, (flags & IN_CODE) !== 0)
  flushPending()
  output.finish()
  const { marks } = output
  finalizeMarks(parts, kinds, marks, output.hasUnderscoreMark, (flags & IN_LINK) === 0)
  const checksPlain = (flags & ENCODE_BACKTICKS) !== 0 || breaks !== 'newline' || extraRuns !== null
  if (output.hasPlainBacktick && (checksPlain || marks !== null || output.hasBoundary)) {
    protectCodeBackticks(parts, kinds, extraRuns, flags, breaks !== 'newline')
  }
  return joinInlineLinks(parts, kinds, paths)
}
