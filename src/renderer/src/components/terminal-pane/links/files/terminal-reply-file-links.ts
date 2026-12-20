import type { IBuffer, ILink } from '@xterm/xterm'
import type { AgentStatusEntry } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import { parseTerminalMarkdownFileHref } from '../../../../../../shared/terminal/links/terminal-markdown-file-links'
import { terminalRangeHasOscLink } from '../../../../../../shared/terminal/links/terminal-osc-link-cells'
import type { ParsedTerminalFileLink } from '../../../../../../shared/terminal/links/terminal-links'
import {
  buildReplyLinkIndex,
  CONTEXT_WINDOW_CHARS,
  isReplyDividerLine,
  normalizeReplyContextText,
  resolveReplyLinkByContext,
  type ReplyLinkBufferContext,
  type ReplyLinkIndex
} from './terminal-reply-file-link-context'

type ReplyFileLink = {
  parsed: ParsedTerminalFileLink
  range: ILink['range']
  cwd?: string
  isBufferValid: () => boolean
}

const MAX_LABEL_ROWS = 12
const MAX_UNIT_CONTEXT_ROWS = 2
const MAX_DOC_CONTEXT_ROWS = 6
const MAX_DOC_SCAN_ROWS = 18
const DOC_CONTEXT_LIMIT = CONTEXT_WINDOW_CHARS * 2
const TABLE_BORDER_LINE = /[│┃║|]/
const LIST_ITEM_START = /^[ \t]*(?:[•●⏺◦▪▫‣]|[-*+]\s|\d+[.)]\s)/

type LabelFragment = {
  text: string
  range: ILink['range']
  startsLine: boolean
  endsLine: boolean
}

function labelFragments(buffer: IBuffer, row: number): LabelFragment[] {
  const line = buffer.getLine(row - 1)
  if (!line) {
    return []
  }
  const fragments: LabelFragment[] = []
  const cell = buffer.getNullCell()
  for (let x = 0; x < line.length; x++) {
    if (!line.getCell(x, cell)?.isUnderline()) {
      continue
    }
    const start = x
    while (x < line.length && line.getCell(x, cell)?.isUnderline()) {
      x++
    }
    const range = { start: { x: start + 1, y: row }, end: { x, y: row } }
    if (!terminalRangeHasOscLink(buffer, range)) {
      fragments.push({
        text: line.translateToString(false, start, x),
        range,
        startsLine: !line.translateToString(false, 0, start).trim(),
        endsLine: !line.translateToString(true, x).trim()
      })
    }
  }
  return fragments
}

function findWrappedLabelSpans(
  label: string,
  fragments: LabelFragment[],
  hovered: number
): { first: LabelFragment; last: LabelFragment }[] {
  const spans: { first: LabelFragment; last: LabelFragment }[] = []
  // Adjacent rows can be separate links. Only consider spans containing the hovered row.
  for (let start = hovered; start >= 0; start--) {
    let remaining = label
    for (let i = start; i < fragments.length && remaining.startsWith(fragments[i].text); i++) {
      remaining = remaining.slice(fragments[i].text.length).trimStart()
      if (!remaining && i >= hovered) {
        spans.push({ first: fragments[start], last: fragments[i] })
        break
      }
    }
  }
  return spans
}

function collectBufferContext(
  buffer: IBuffer,
  rowIndex: number,
  initial: string,
  direction: -1 | 1,
  mode: 'unit' | 'doc',
  rowText = ''
): string {
  const limit = mode === 'unit' ? CONTEXT_WINDOW_CHARS : DOC_CONTEXT_LIMIT
  const clip = (text: string): string => (direction < 0 ? text.slice(-limit) : text.slice(0, limit))
  if (
    mode === 'unit' &&
    (TABLE_BORDER_LINE.test(rowText) || (direction < 0 && LIST_ITEM_START.test(rowText)))
  ) {
    return clip(initial)
  }
  const parts = initial ? [initial] : []
  const maxSteps = mode === 'unit' ? MAX_UNIT_CONTEXT_ROWS : MAX_DOC_SCAN_ROWS
  const maxRows = mode === 'unit' ? MAX_UNIT_CONTEXT_ROWS : MAX_DOC_CONTEXT_ROWS
  let totalLen = initial.length
  let collected = 0
  for (let step = 1; step <= maxSteps && collected < maxRows && totalLen < limit; step++) {
    const y = rowIndex + step * direction
    const raw = y >= 0 && y < buffer.length ? buffer.getLine(y)?.translateToString(true) : undefined
    if (raw === undefined) {
      break
    }
    if (isReplyDividerLine(raw)) {
      if (mode === 'unit') {
        break
      }
      continue
    }
    if (
      mode === 'unit' &&
      (TABLE_BORDER_LINE.test(raw) || (direction > 0 && LIST_ITEM_START.test(raw)))
    ) {
      break
    }
    const norm = normalizeReplyContextText(raw)
    if (norm) {
      if (direction < 0) {
        parts.unshift(norm)
      } else {
        parts.push(norm)
      }
      totalLen += norm.length + 1
      collected += 1
    }
    if (mode === 'unit' && direction < 0 && LIST_ITEM_START.test(raw)) {
      break
    }
  }
  return clip(parts.join(' '))
}

function extractBufferContext(
  buffer: IBuffer,
  spanFirst: LabelFragment,
  spanLast: LabelFragment
): ReplyLinkBufferContext {
  const firstRow = spanFirst.range.start.y - 1
  const lastRow = spanLast.range.end.y - 1
  const firstLine = buffer.getLine(firstRow)
  const lastLine = buffer.getLine(lastRow)
  const rowBefore = normalizeReplyContextText(
    firstLine?.translateToString(false, 0, spanFirst.range.start.x - 1) ?? ''
  )
  const rowAfter = normalizeReplyContextText(
    lastLine?.translateToString(true, spanLast.range.end.x) ?? ''
  )
  const firstText = firstLine?.translateToString(true) ?? ''
  const lastText = lastLine?.translateToString(true) ?? ''
  return {
    rowBefore,
    rowAfter,
    unitBufBefore: collectBufferContext(buffer, firstRow, rowBefore, -1, 'unit', firstText),
    unitBufAfter: collectBufferContext(buffer, lastRow, rowAfter, 1, 'unit', lastText),
    docBufBefore: collectBufferContext(buffer, firstRow, rowBefore, -1, 'doc'),
    docBufAfter: collectBufferContext(buffer, lastRow, rowAfter, 1, 'doc')
  }
}

function resolveSpanDestination(
  buffer: IBuffer,
  label: string,
  spanFirst: LabelFragment,
  spanLast: LabelFragment,
  index: ReplyLinkIndex
): string | null {
  const unique = index.uniqueHrefByLabel.get(label)
  return unique !== undefined
    ? unique
    : resolveReplyLinkByContext(label, index, extractBufferContext(buffer, spanFirst, spanLast))
}

// The transcript wraps at spaces and splits long words. Keep only the hovered row clickable.
function labelDestination(
  buffer: IBuffer,
  fragment: LabelFragment,
  index: ReplyLinkIndex
): string | null {
  const fragments: LabelFragment[] = [fragment]
  let first = fragment
  let last = fragment
  while (first.startsLine && fragments.length < MAX_LABEL_ROWS) {
    const previous = labelFragments(buffer, first.range.start.y - 1).at(-1)
    if (!previous?.endsLine) {
      break
    }
    fragments.unshift(previous)
    first = previous
  }
  const hovered = fragments.length - 1
  while (last.endsLine && fragments.length < MAX_LABEL_ROWS) {
    const next = labelFragments(buffer, last.range.end.y + 1)[0]
    if (!next?.startsLine) {
      break
    }
    fragments.push(next)
    last = next
  }
  if (fragments.length === 1) {
    return index.occurrencesByLabel.has(fragment.text)
      ? resolveSpanDestination(buffer, fragment.text, fragment, fragment, index)
      : null
  }
  let matchedHref: string | null = null
  for (const label of index.occurrencesByLabel.keys()) {
    for (const span of findWrappedLabelSpans(label, fragments, hovered)) {
      const href = resolveSpanDestination(buffer, label, span.first, span.last, index)
      if (!href) {
        continue
      }
      if (matchedHref && matchedHref !== href) {
        return null
      }
      matchedHref = href
    }
  }
  return matchedHref
}

// The full-screen transcript prints only an underlined label. Its destination lives in the pane's reply.
export function createReplyFileLinkReader(
  readStatus: () => AgentStatusEntry | undefined,
  readBuffer: () => IBuffer
): (row: number) => ReplyFileLink[] {
  let cachedMessage: string | undefined
  let previousReply: string | undefined
  let index: ReplyLinkIndex = {
    uniqueHrefByLabel: new Map(),
    occurrencesByLabel: new Map(),
    previousByLabel: new Map()
  }
  return (row) => {
    const buffer = readBuffer()
    if (buffer.type !== 'alternate') {
      return []
    }
    const status = readStatus()
    const message = status?.lastAssistantMessage
    if (
      status?.agentType !== 'codex' ||
      status.sessionBoundary ||
      status.lastAssistantMessageIsToolOutput ||
      !message?.includes('](')
    ) {
      return []
    }
    const links: ReplyFileLink[] = []
    for (const fragment of labelFragments(buffer, row)) {
      if (cachedMessage !== message || previousReply !== status.lastCompletedAssistantMessage) {
        index = buildReplyLinkIndex(message, status.lastCompletedAssistantMessage)
        previousReply = status.lastCompletedAssistantMessage
        cachedMessage = message
      }
      const href = labelDestination(buffer, fragment, index)
      if (!href || href.startsWith('#') || href.includes('?')) {
        continue
      }
      const target = parseTerminalMarkdownFileHref(href)
      if (!target || /^[\\/]{2}/.test(target.pathText) || /\p{Cc}/u.test(target.pathText)) {
        continue
      }
      const { text: displayText, range } = fragment
      links.push({
        parsed: { ...target, displayText, startIndex: 0, endIndex: displayText.length },
        range,
        cwd: status.providerSession?.cwd,
        isBufferValid: () => {
          const current = readStatus()
          return (
            current?.agentType === 'codex' &&
            !current.sessionBoundary &&
            !current.lastAssistantMessageIsToolOutput &&
            current.lastAssistantMessage === message &&
            current.lastCompletedAssistantMessage === status.lastCompletedAssistantMessage &&
            current.providerSession?.id === status.providerSession?.id &&
            current.providerSession?.cwd === status.providerSession?.cwd &&
            readBuffer() === buffer &&
            labelFragments(buffer, row).some(
              (part) =>
                part.range.start.x === range.start.x &&
                part.text === displayText &&
                labelDestination(buffer, part, index) === href
            )
          )
        }
      })
    }
    return links
  }
}

export type ReplyFileLinkReader = ReturnType<typeof createReplyFileLinkReader>
