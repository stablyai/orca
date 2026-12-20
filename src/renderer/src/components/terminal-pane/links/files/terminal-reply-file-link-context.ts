import type { IBuffer, ILink } from '@xterm/xterm'
import type { Nodes } from 'mdast'
import remarkParse from 'remark-parse'
import { unified } from 'unified'

export type LinkOccurrence = {
  href: string
  before: string
  after: string
  fromPrevious: boolean
}

export type ReplyLabelEntry = {
  uniqueHref: string | null
  occurrences: LinkOccurrence[]
}

type ScreenContext = {
  lineBefore: string
  lineAfter: string
  before: string
  after: string
}

const parser = unified().use(remarkParse)
const CONTEXT_ROWS = 6
const MAX_CONTEXT_CHARS = 160
const RAW_CONTEXT_SLICE = 320
const BOX_AND_BULLET_RE = /[\u2500-\u257F|\u2022\u25E6\u25AA\u25B8\u25CF\u25CB\u25C6]/g
const LINE_BULLET_RE = /^\s*[-*+]\s+/gm
const TABLE_RULE_RE = /(?:^|\s):?-{2,}:?(?=\s|$)/g
const ALNUM_RE = /[\p{L}\p{N}]/u

function normalizeContext(text: string): string {
  return text
    .replace(BOX_AND_BULLET_RE, ' ')
    .replace(LINE_BULLET_RE, '')
    .replace(TABLE_RULE_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function trimContext(text: string, edge: 'head' | 'tail'): string {
  if (text.length <= MAX_CONTEXT_CHARS) {
    return text
  }
  if (edge === 'tail') {
    const sliced = text.slice(-MAX_CONTEXT_CHARS)
    const space = sliced.indexOf(' ')
    return space === -1 ? sliced : sliced.slice(space + 1)
  }
  const sliced = text.slice(0, MAX_CONTEXT_CHARS)
  const space = sliced.lastIndexOf(' ')
  return space === -1 ? sliced : sliced.slice(0, space)
}

function extractReplyOccurrences(
  message: string,
  fromPrevious: boolean
): { label: string; occurrence: LinkOccurrence }[] {
  const parts: string[] = []
  let length = 0
  const rawLinks: { label: string; href: string; start: number; end: number }[] = []

  function append(value: string): void {
    if (!value) {
      return
    }
    parts.push(value)
    length += value.length
  }

  function visit(node: Nodes): void {
    if (
      node.type === 'text' ||
      node.type === 'inlineCode' ||
      node.type === 'code' ||
      node.type === 'html'
    ) {
      append(node.value)
      return
    }
    if (node.type === 'break' || node.type === 'thematicBreak') {
      append('\n')
      return
    }
    if (node.type === 'image') {
      append(node.alt ?? '')
      return
    }
    if (node.type === 'link') {
      const start = length
      const beforeCount = parts.length
      node.children.forEach(visit)
      rawLinks.push({
        label: parts.slice(beforeCount).join(''),
        href: node.url,
        start,
        end: length
      })
      return
    }
    if (node.type === 'list') {
      const startNum = node.ordered ? (node.start ?? 1) : null
      node.children.forEach((child, index) => {
        if (length > 0) {
          append('\n')
        }
        if (startNum !== null) {
          append(`${startNum + index}. `)
        }
        visit(child)
      })
      return
    }
    if ('children' in node) {
      const isBlockContainer =
        node.type === 'root' || node.type === 'blockquote' || node.type === 'listItem'
      node.children.forEach((child, index) => {
        if (isBlockContainer && index > 0 && length > 0) {
          append('\n')
        }
        visit(child)
      })
    }
  }

  visit(parser.parse(message))
  const plain = parts.join('')
  return rawLinks.map(({ label, href, start, end }) => ({
    label,
    occurrence: {
      href,
      before: trimContext(
        normalizeContext(plain.slice(Math.max(0, start - RAW_CONTEXT_SLICE), start)),
        'tail'
      ),
      after: trimContext(normalizeContext(plain.slice(end, end + RAW_CONTEXT_SLICE)), 'head'),
      fromPrevious
    }
  }))
}

export function replyFileTargets(
  message: string,
  previousReply?: string
): Map<string, ReplyLabelEntry> {
  const targets = new Map<string, ReplyLabelEntry>()
  for (const { label, occurrence } of extractReplyOccurrences(message, false)) {
    const entry = targets.get(label)
    if (!entry) {
      targets.set(label, { uniqueHref: occurrence.href, occurrences: [occurrence] })
    } else {
      if (entry.uniqueHref !== occurrence.href) {
        entry.uniqueHref = null
      }
      entry.occurrences.push(occurrence)
    }
  }
  // The previous turn can still be on screen with the same label pointing somewhere else.
  if (previousReply?.includes('](') && previousReply !== message) {
    for (const { label, occurrence } of extractReplyOccurrences(previousReply, true)) {
      const entry = targets.get(label)
      if (!entry) {
        continue
      }
      if (entry.uniqueHref !== occurrence.href) {
        entry.uniqueHref = null
      }
      entry.occurrences.push(occurrence)
    }
  }
  return targets
}

function readScreenContext(
  buffer: IBuffer,
  spanStart: ILink['range']['start'],
  spanEnd: ILink['range']['end']
): ScreenContext {
  const startLine = buffer.getLine(spanStart.y - 1)
  const endLine = buffer.getLine(spanEnd.y - 1)
  const sameLineLeft = startLine ? startLine.translateToString(false, 0, spanStart.x - 1) : ''
  const sameLineRight = endLine ? endLine.translateToString(true, spanEnd.x) : ''
  const above: string[] = []
  for (let row = Math.max(0, spanStart.y - 1 - CONTEXT_ROWS); row < spanStart.y - 1; row++) {
    const text = buffer.getLine(row)?.translateToString(true)
    if (text) {
      above.push(text)
    }
  }
  const below: string[] = []
  for (let row = spanEnd.y; row < Math.min(buffer.length, spanEnd.y + CONTEXT_ROWS); row++) {
    const text = buffer.getLine(row)?.translateToString(true)
    if (text) {
      below.push(text)
    }
  }
  return {
    lineBefore: normalizeContext(sameLineLeft),
    lineAfter: normalizeContext(sameLineRight),
    before: normalizeContext([...above, sameLineLeft].join('\n')),
    after: normalizeContext([sameLineRight, ...below].join('\n'))
  }
}

function isContextEdgeCompatible(
  candidate: string,
  screenLine: string,
  edge: 'left' | 'right'
): boolean {
  if (!candidate || !screenLine) {
    return true
  }
  return edge === 'left'
    ? candidate.endsWith(screenLine) || screenLine.endsWith(candidate)
    : candidate.startsWith(screenLine) || screenLine.startsWith(candidate)
}

function commonEdgeAnchorLength(a: string, b: string, edge: 'suffix' | 'prefix'): number {
  let matched = 0
  const limit = Math.min(a.length, b.length)
  if (edge === 'suffix') {
    while (matched < limit && a[a.length - 1 - matched] === b[b.length - 1 - matched]) {
      matched++
    }
    if (matched === 0) {
      return 0
    }
    const aIdx = a.length - matched
    const bIdx = b.length - matched
    const splitsToken =
      (aIdx > 0 && a[aIdx - 1] !== ' ' && a[aIdx] !== ' ') ||
      (bIdx > 0 && b[bIdx - 1] !== ' ' && b[bIdx] !== ' ')
    if (splitsToken) {
      const space = a.slice(aIdx).indexOf(' ')
      matched = space === -1 ? 0 : matched - space - 1
    }
    const text = a.slice(a.length - matched).trim()
    return ALNUM_RE.test(text) ? text.length : 0
  }
  while (matched < limit && a[matched] === b[matched]) {
    matched++
  }
  if (matched === 0) {
    return 0
  }
  const splitsToken =
    (matched < a.length && a[matched - 1] !== ' ' && a[matched] !== ' ') ||
    (matched < b.length && b[matched - 1] !== ' ' && b[matched] !== ' ')
  if (splitsToken) {
    const space = a.lastIndexOf(' ', matched - 1)
    matched = space === -1 ? 0 : space
  }
  const text = a.slice(0, matched).trim()
  return ALNUM_RE.test(text) ? text.length : 0
}

export function resolveReplyLabelHref(
  buffer: IBuffer,
  entry: ReplyLabelEntry,
  spanStart: ILink['range']['start'],
  spanEnd: ILink['range']['end']
): string | null {
  if (entry.uniqueHref !== null) {
    return entry.uniqueHref
  }
  const ctx = readScreenContext(buffer, spanStart, spanEnd)
  let bestScore = 0
  let bestHref: string | null = null
  let tied = false
  for (const candidate of entry.occurrences) {
    if (
      !isContextEdgeCompatible(candidate.before, ctx.lineBefore, 'left') ||
      !isContextEdgeCompatible(candidate.after, ctx.lineAfter, 'right')
    ) {
      continue
    }
    const score =
      commonEdgeAnchorLength(candidate.before, ctx.before, 'suffix') +
      commonEdgeAnchorLength(candidate.after, ctx.after, 'prefix')
    if (score === 0) {
      continue
    }
    const candidateHref = candidate.fromPrevious ? null : candidate.href
    if (score > bestScore) {
      bestScore = score
      bestHref = candidateHref
      tied = false
    } else if (score === bestScore && bestHref !== candidateHref) {
      tied = true
    }
  }
  if (tied || bestScore === 0 || !bestHref) {
    return null
  }
  // Refuse if an uncontradicted previous-turn occurrence with another target could explain this spot.
  for (const candidate of entry.occurrences) {
    if (!candidate.fromPrevious || candidate.href === bestHref) {
      continue
    }
    const beforeMatches = !candidate.before || ctx.before.endsWith(candidate.before)
    const afterMatches = !candidate.after || ctx.after.startsWith(candidate.after)
    if (
      beforeMatches &&
      afterMatches &&
      (candidate.before || candidate.after || (!ctx.lineBefore && !ctx.lineAfter))
    ) {
      return null
    }
  }
  return bestHref
}
