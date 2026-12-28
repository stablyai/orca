import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import { isRootAgentJournalItem } from '../../shared/agent-session/journal/agent-session-journal-producer'
import { dispatchWasWithdrawn } from '../../shared/agent-session/requests/structured-agent-session-dispatch-rejection'
import { isActionableStructuredAgentSessionPrompt } from '../../shared/agent-session/view/structured-agent-session-live-turn'
import {
  ANSI,
  sanitizeTerminalText,
  singleLinePreview,
  summarizeToolInput
} from './chat-attach-ansi'
export { formatStatusLine } from './chat-attach-status'
export {
  formatAttachHeader,
  formatPromptActionBarLines,
  formatPromptContextLines,
  type PromptUiState
} from './chat-attach-prompt-render'
export {
  capTailLinesToRows,
  countVisualRows,
  sanitizeTerminalText,
  stripAnsi,
  visibleLength
} from './chat-attach-ansi'

export type FlushedJournalCursor = { sequence: number; sequenceIndex: number }

export function isAfterFlushedCursor(
  item: Pick<AgentJournalRenderItem, 'sequence' | 'sequenceIndex'>,
  cursor: FlushedJournalCursor | null
): boolean {
  if (!cursor) {
    return true
  }
  return item.sequence !== cursor.sequence
    ? item.sequence > cursor.sequence
    : (item.sequenceIndex ?? 0) > cursor.sequenceIndex
}

export function partitionJournalLines(args: {
  items: readonly AgentJournalRenderItem[]
  submissions?: readonly AgentJournalSubmission[]
  isWorking: boolean
  actionablePromptIds?: readonly string[]
  flushedCursor: FlushedJournalCursor | null
}): { settledLines: string[]; liveLines: string[]; nextCursor: FlushedJournalCursor | null } {
  const byId = indexSubmissionsByItemId(args.submissions)
  const settledCount = computeSettledPrefixCount(
    args.items,
    args.isWorking,
    args.actionablePromptIds,
    byId
  )
  let nextCursor = args.flushedCursor
  const settledLines: string[] = []
  for (let i = 0; i < settledCount; i++) {
    const item = args.items[i]
    if (isAfterFlushedCursor(item, nextCursor)) {
      for (const line of formatJournalItemLines(item, byId)) {
        settledLines.push(line)
      }
      nextCursor = { sequence: item.sequence, sequenceIndex: item.sequenceIndex ?? 0 }
    }
  }
  const liveLines: string[] = []
  for (let i = settledCount; i < args.items.length; i++) {
    if (isAfterFlushedCursor(args.items[i], nextCursor)) {
      for (const line of formatJournalItemLines(args.items[i], byId)) {
        liveLines.push(line)
      }
    }
  }
  return { settledLines, liveLines, nextCursor }
}

export function indexSubmissionsByItemId(
  submissions?: readonly AgentJournalSubmission[]
): ReadonlyMap<string, AgentJournalSubmission> {
  const map = new Map<string, AgentJournalSubmission>()
  if (submissions) {
    for (const sub of submissions) {
      map.set(agentJournalSubmissionKey(sub.clientMessageId), sub)
    }
  }
  return map
}

export function computeSettledPrefixCount(
  items: readonly AgentJournalRenderItem[],
  isWorking: boolean,
  actionablePromptIds?: readonly string[],
  submissionsByItemId?: ReadonlyMap<string, AgentJournalSubmission>
): number {
  const lastAssistant = isWorking
    ? items.findLastIndex(
        (item) =>
          isRootAgentJournalItem(item) &&
          item.body.kind === 'message' &&
          item.body.role === 'assistant'
      )
    : -1
  let settled = 0
  for (let i = 0; i < items.length; i++) {
    const item = items[i]
    if (!isRootAgentJournalItem(item)) {
      settled = i + 1
      continue
    }
    const { body } = item
    const sub = submissionsByItemId?.get(item.itemId)
    const unsettled =
      i === lastAssistant ||
      (body.kind === 'message' && body.role === 'user' && sub?.dispatchState === 'pending') ||
      (body.kind === 'tool-call' && body.state === 'running') ||
      ((body.kind === 'approval' || body.kind === 'question') &&
        body.resolution.state === 'pending' &&
        isActionableStructuredAgentSessionPrompt(item.itemId, actionablePromptIds)) ||
      (body.kind === 'message' && body.role === 'reasoning' && body.state === 'running')
    if (unsettled) {
      break
    }
    settled = i + 1
  }
  return settled
}

export function formatJournalItemLines(
  item: AgentJournalRenderItem,
  submissionsByItemId?: ReadonlyMap<string, AgentJournalSubmission>
): string[] {
  if (!isRootAgentJournalItem(item)) {
    return []
  }
  const { body } = item
  if (body.kind === 'message') {
    const sub = body.role === 'user' ? submissionsByItemId?.get(item.itemId) : undefined
    if (
      sub?.dispatchState === 'rejected' &&
      (dispatchWasWithdrawn(sub) || sub.keptAsQueuedMessageId)
    ) {
      return []
    }
    const lines = formatMessageLines(body)
    if (lines.length === 0 || !sub) {
      return lines
    }
    if (sub.dispatchState === 'pending') {
      lines.push(`  ${ANSI.dim}(sending…)${ANSI.reset}`)
    } else if (sub.dispatchState === 'rejected') {
      const reason = sub.reason ? `: ${sanitizeTerminalText(sub.reason, true)}` : ''
      lines.push(`  ${ANSI.red}[send rejected${reason}]${ANSI.reset}`)
    } else if (sub.dispatchState === 'unknown') {
      lines.push(`  ${ANSI.yellow}[delivery unconfirmed]${ANSI.reset}`)
    }
    return lines
  }
  if (body.kind === 'tool-call') {
    const icon =
      body.state === 'running'
        ? `${ANSI.yellow}▸`
        : body.state === 'failed'
          ? `${ANSI.red}✗`
          : `${ANSI.green}✓`
    const arg = summarizeToolInput(body.input)
    const suffix = body.state === 'running' ? ` ${ANSI.dim}(running…)${ANSI.reset}` : ''
    return [
      `  ${icon}${ANSI.reset} ${ANSI.dim}${sanitizeTerminalText(body.name, true)}${arg ? ` ${arg}` : ''}${ANSI.reset}${suffix}`
    ]
  }
  if (body.kind === 'diff') {
    const lines = [`  ${ANSI.yellow}diff ${sanitizeTerminalText(body.path, true)}${ANSI.reset}`]
    const patchLines = sanitizeTerminalText(body.patch.head).split('\n')
    for (const pl of patchLines.slice(0, 16)) {
      if (!pl) {
        continue
      }
      const color =
        pl.startsWith('+') && !pl.startsWith('+++')
          ? ANSI.green
          : pl.startsWith('-') && !pl.startsWith('---')
            ? ANSI.red
            : pl.startsWith('@@')
              ? ANSI.cyan
              : ANSI.dim
      lines.push(`    ${color}${pl}${ANSI.reset}`)
    }
    if (body.patch.truncated || patchLines.length > 16) {
      lines.push(`    ${ANSI.dim}… (diff truncated; view full diff in Orca)${ANSI.reset}`)
    }
    return lines
  }
  if (body.kind === 'approval' && body.resolution.state !== 'pending') {
    const resolved = body.resolution.state === 'resolved'
    const who =
      body.resolution.resolvedByDevice?.kind === 'named'
        ? ` (${sanitizeTerminalText(body.resolution.resolvedByDevice.name, true)})`
        : ''
    return [
      `  ${resolved ? `${ANSI.green}✓ Resolved` : `${ANSI.yellow}⊘ Cancelled`}: ${sanitizeTerminalText(body.title, true)}${who}${ANSI.reset}`
    ]
  }
  if (body.kind === 'question' && body.resolution.state !== 'pending') {
    const icon = body.resolution.state === 'resolved' ? `${ANSI.green}✓` : `${ANSI.yellow}⊘`
    return [`  ${icon} Question answered: ${singleLinePreview(body.question, 100)}${ANSI.reset}`]
  }
  if (body.kind === 'status') {
    return [
      `  ${body.failure ? ANSI.red : ANSI.dim}[${body.failure ? 'error' : 'status'}] ${sanitizeTerminalText(body.text, true)}${ANSI.reset}`
    ]
  }
  return []
}

function formatMessageLines(
  body: Extract<AgentJournalRenderItem['body'], { kind: 'message' }>
): string[] {
  if (body.role === 'reasoning') {
    return [`  ${ANSI.dim}▸ ${body.state === 'running' ? 'Thinking…' : 'Thought'}${ANSI.reset}`]
  }
  const parts: string[] = []
  for (const block of body.blocks) {
    if (block.type === 'text' && block.text.length > 0) {
      parts.push(sanitizeTerminalText(block.text))
    } else if (block.type === 'image-ref') {
      const name = sanitizeTerminalText(
        block.path?.split(/[\\/]/).pop() ?? block.alt ?? 'image',
        true
      )
      parts.push(`${ANSI.dim}[image: ${name}]${ANSI.reset}`)
    }
  }
  if (parts.length === 0) {
    return []
  }
  const agentFromLabel =
    body.role === 'user' && body.from?.kind === 'agent'
      ? body.from.senders
          .map((s) => s.name)
          .filter((name): name is string => Boolean(name))
          .map((name) => sanitizeTerminalText(name, true))
          .join(', ')
      : null
  const header =
    body.role === 'user' && body.from?.kind === 'agent'
      ? `${ANSI.bold}${ANSI.yellow}Agent${agentFromLabel ? ` (${agentFromLabel})` : ''}${ANSI.reset}`
      : body.role === 'user'
        ? `${ANSI.bold}${ANSI.cyan}You${ANSI.reset}`
        : body.role === 'assistant'
          ? `${ANSI.bold}${ANSI.green}Assistant${ANSI.reset}`
          : `${ANSI.dim}${sanitizeTerminalText(body.role, true)}${ANSI.reset}`
  const styled: string[] = ['', header]
  let inFence = false
  for (const line of parts.join('\n').split('\n')) {
    if (line.trimStart().startsWith('```')) {
      inFence = !inFence
      styled.push(`${ANSI.dim}${line}${ANSI.reset}`)
    } else if (inFence) {
      styled.push(`${ANSI.dim}  ${line}${ANSI.reset}`)
    } else if (/^#{1,6}\s/.test(line)) {
      styled.push(`${ANSI.bold}${line}${ANSI.reset}`)
    } else {
      styled.push(line)
    }
  }
  return styled
}
