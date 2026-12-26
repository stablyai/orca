import type { IBuffer, ILink } from '@xterm/xterm'
import type { Nodes } from 'mdast'
import remarkParse from 'remark-parse'
import { unified } from 'unified'
import type { AgentStatusEntry } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import { parseTerminalMarkdownFileHref } from '../../../../../../shared/terminal/links/terminal-markdown-file-links'
import { terminalRangeHasOscLink } from '../../../../../../shared/terminal/links/terminal-osc-link-cells'
import type { ParsedTerminalFileLink } from '../../../../../../shared/terminal/links/terminal-links'

type ReplyFileLink = {
  parsed: ParsedTerminalFileLink
  range: ILink['range']
  cwd?: string
  isBufferValid: () => boolean
}

const parser = unified().use(remarkParse)
const MAX_LABEL_ROWS = 12

function labelText(node: Nodes): string {
  if (node.type === 'text' || node.type === 'inlineCode') {
    return node.value
  }
  return 'children' in node ? node.children.map(labelText).join('') : ''
}

function replyFileTargets(message: string, previousReply?: string): Map<string, string | null> {
  const targets = new Map<string, string | null>()
  function visit(node: Nodes): void {
    if (node.type === 'link') {
      const label = labelText(node)
      const previous = targets.get(label)
      targets.set(label, previous === undefined || previous === node.url ? node.url : null)
    } else if ('children' in node) {
      node.children.forEach(visit)
    }
  }
  visit(parser.parse(message))
  // The previous turn can still be on screen with the same label pointing somewhere else.
  if (previousReply?.includes('](') && previousReply !== message) {
    for (const [label, href] of replyFileTargets(previousReply)) {
      if (targets.has(label) && targets.get(label) !== href) {
        targets.set(label, null)
      }
    }
  }
  return targets
}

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

function matchesWrappedLabel(label: string, parts: string[], hovered: number): boolean {
  // Adjacent rows can be separate links. Only consider spans containing the hovered row.
  for (let start = hovered; start >= 0; start--) {
    let remaining = label
    for (let i = start; i < parts.length && remaining.startsWith(parts[i]); i++) {
      remaining = remaining.slice(parts[i].length).trimStart()
      if (!remaining && i >= hovered) {
        return true
      }
    }
  }
  return false
}

// The transcript wraps at spaces and splits long words. Keep only the hovered row clickable.
function labelDestination(
  buffer: IBuffer,
  fragment: LabelFragment,
  targets: Map<string, string | null>
): string | null {
  const direct = targets.get(fragment.text)
  if (direct === null) {
    return null
  }
  const parts = [fragment.text]
  let first = fragment
  let last = fragment
  while (first.startsLine && parts.length < MAX_LABEL_ROWS) {
    const previous = labelFragments(buffer, first.range.start.y - 1).at(-1)
    if (!previous?.endsLine) {
      break
    }
    parts.unshift(previous.text)
    first = previous
  }
  const hovered = parts.length - 1
  while (last.endsLine && parts.length < MAX_LABEL_ROWS) {
    const next = labelFragments(buffer, last.range.start.y + 1)[0]
    if (!next?.startsLine) {
      break
    }
    parts.push(next.text)
    last = next
  }
  if (parts.length === 1) {
    return direct ?? null
  }
  let match = direct
  for (const [label, href] of targets) {
    if (!matchesWrappedLabel(label, parts, hovered)) {
      continue
    }
    if (!href || (match && match !== href)) {
      return null
    }
    match = href
  }
  return match ?? null
}

// The full-screen transcript prints only an underlined label. Its destination lives in the pane's reply.
export function createReplyFileLinkReader(
  readStatus: () => AgentStatusEntry | undefined,
  readBuffer: () => IBuffer
): (row: number) => ReplyFileLink[] {
  let cachedMessage: string | undefined
  let previousReply: string | undefined
  let targets = new Map<string, string | null>()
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
        targets = replyFileTargets(message, status.lastCompletedAssistantMessage)
        previousReply = status.lastCompletedAssistantMessage
        cachedMessage = message
      }
      const href = labelDestination(buffer, fragment, targets)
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
                labelDestination(buffer, part, targets) === href
            )
          )
        }
      })
    }
    return links
  }
}

export type ReplyFileLinkReader = ReturnType<typeof createReplyFileLinkReader>
