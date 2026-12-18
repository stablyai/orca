// Parent transcript and inbox directive parsing, deduplication, and invoke-label queue helpers.

import { isSafeAntigravityConversationId } from './antigravity-brain-paths'
import { unquoteTranscriptArg, type TranscriptLine } from './antigravity-child-transcript-codec'

const MAX_PENDING_INVOKE_LABELS = 64
const MAX_DEDUPE_ENTRIES = 256
const MESSAGE_HEADER_LINE = /^\[Message\](?=\s|$)/m
const SYSTEM_MESSAGE_CLOSE = '</system_message>'
// Line-anchored so a file view or grep hit quoting the phrase is not read as a spawn.
const SPAWN_RESULT_LINE = /^Created the following subagent:/m
const SUBAGENT_ERROR_NOTICE =
  /^The subagent\b[^\n]{0,512}?\bwith id\s+"?([A-Za-z0-9-]{1,128})"?\s+encountered an error and has either stopped or failed to start execution(?::\s*([\s\S]*))?/i

export type PendingInvokeLabel = {
  label: string
  expectedStepIndex?: number
}

export type ParentTranscriptDirective =
  | { kind: 'clear-pending-labels' }
  | { kind: 'pending-label'; label: string; expectedStepIndex?: number }
  | { kind: 'tool-result-settled'; stepIndex: number }
  | { kind: 'spawned'; id: string; stepIndex?: number }
  | { kind: 'child-message'; id: string }
  | { kind: 'wake'; id: string }
  | { kind: 'idle'; id: string }
  | { kind: 'failed'; id: string; error?: string }
  | { kind: 'stop-all'; endOffset?: number }
  | { kind: 'stop-ids'; ids: ReadonlySet<string> }

export type ParentDirectiveSource = 'transcript' | 'messages'

export type ParentMessageDedupe = Map<string, { source: ParentDirectiveSource; count: number }>

const stopAllDirective = (endOffset?: number): ParentTranscriptDirective =>
  endOffset === undefined ? { kind: 'stop-all' } : { kind: 'stop-all', endOffset }

function stripSystemMessageClose(body: string): string {
  const trimmed = body.trim()
  return trimmed.slice(-SYSTEM_MESSAGE_CLOSE.length).toLowerCase() === SYSTEM_MESSAGE_CLOSE
    ? trimmed.slice(0, -SYSTEM_MESSAGE_CLOSE.length).trimEnd()
    : trimmed
}

// agy prefixes the envelope with a preamble line, so the header is found per line, not at content start.
function parseSystemMessageEnvelope(content: string): {
  sender?: string
  timestamp?: string
  body: string
} {
  const headerStart = MESSAGE_HEADER_LINE.exec(content)?.index
  if (headerStart === undefined) {
    return { body: content }
  }
  const lineEnd = content.indexOf('\n', headerStart)
  const headerLine = content.slice(headerStart, lineEnd === -1 ? undefined : lineEnd)
  const contentIndex = headerLine.indexOf(' content=')
  const header = contentIndex === -1 ? headerLine : headerLine.slice(0, contentIndex)
  const sender = /\bsender=([A-Za-z0-9-]+)(?=\s|$)/.exec(header)?.[1]
  const timestamp = /\btimestamp=([^\s]+)(?=\s|$)/.exec(header)?.[1]
  const body =
    contentIndex === -1
      ? ''
      : stripSystemMessageClose(content.slice(headerStart + contentIndex + ' content='.length))
  return { sender, timestamp, body }
}

function normalizeMessageTimestamp(timestamp?: string): string | undefined {
  const trimmed = timestamp?.trim()
  if (!trimmed) {
    return undefined
  }
  return trimmed.replace(/\.\d+(?=(?:Z|[+-]\d{2}:\d{2})$)/i, '')
}

export function messageDirectiveDedupeKey(
  timestamp: string | undefined,
  sender: string | undefined,
  directive: ParentTranscriptDirective
): string | undefined {
  const normalizedTs = normalizeMessageTimestamp(timestamp)
  const normalizedSender = sender?.trim().toLowerCase()
  if (!normalizedTs || !normalizedSender) {
    return undefined
  }
  if (directive.kind === 'child-message') {
    return `${normalizedTs}|${normalizedSender}|msg:${directive.id}`
  }
  if (directive.kind === 'idle') {
    return `${normalizedTs}|${normalizedSender}|idle:${directive.id}`
  }
  if (directive.kind === 'failed') {
    return `${normalizedTs}|${normalizedSender}|failed:${directive.id}`
  }
  if (directive.kind === 'stop-all') {
    return `${normalizedTs}|${normalizedSender}|stop-all`
  }
  return undefined
}

export function hasOppositeSourceDedupeCredit(
  dedupe: ParentMessageDedupe,
  source: ParentDirectiveSource,
  key?: string
): boolean {
  if (!key) {
    return false
  }
  const existing = dedupe.get(key)
  return existing !== undefined && existing.source !== source && existing.count > 0
}

export function consumeOrRecordMessageDedupe(
  dedupe: ParentMessageDedupe,
  source: ParentDirectiveSource,
  key?: string
): boolean {
  if (!key) {
    return true
  }
  const existing = dedupe.get(key)
  if (existing && existing.source !== source && existing.count > 0) {
    existing.count -= 1
    if (existing.count <= 0) {
      dedupe.delete(key)
    }
    return false
  }
  const nextCount = existing && existing.source === source ? existing.count + 1 : 1
  dedupe.delete(key)
  dedupe.set(key, { source, count: nextCount })
  while (dedupe.size > MAX_DEDUPE_ENTRIES) {
    const oldest = dedupe.keys().next().value
    if (oldest === undefined) {
      break
    }
    dedupe.delete(oldest)
  }
  return true
}

export function parseAntigravityMessageDirective(input: {
  sender?: string
  body: string
  lineEndOffset?: number
  requireExplicitSender?: boolean
}): ParentTranscriptDirective | null {
  const sender = input.sender?.trim()
  const lowerSender = sender?.toLowerCase()
  if (sender && lowerSender !== 'system') {
    if (
      input.requireExplicitSender &&
      (lowerSender === 'user' || !isSafeAntigravityConversationId(sender))
    ) {
      return null
    }
    return { kind: 'child-message', id: sender }
  }
  if (input.requireExplicitSender && lowerSender !== 'system') {
    return null
  }
  const { body } = input
  const idleId = /Subagent\s+([A-Za-z0-9-]+)\s+has gone idle\./i.exec(body)?.[1]
  if (idleId) {
    return { kind: 'idle', id: idleId }
  }
  if (
    body.includes('All your subagents and background tasks have been stopped') ||
    body.includes('stopped due to user force cancellation') ||
    body.includes('stopped due to server restart')
  ) {
    return stopAllDirective(input.lineEndOffset)
  }
  if (lowerSender === 'system') {
    const failed = SUBAGENT_ERROR_NOTICE.exec(body)
    if (failed) {
      const error = failed[2]?.trim() || undefined
      return { kind: 'failed', id: failed[1], ...(error ? { error } : {}) }
    }
  }
  return null
}

export function recordPendingInvokeLabel(
  pending: PendingInvokeLabel[],
  label: string,
  expectedStepIndex?: number
): void {
  if (pending.length >= MAX_PENDING_INVOKE_LABELS) {
    pending.shift()
  }
  pending.push({ label, expectedStepIndex })
}

export function prunePendingInvokeLabelAtStep(
  pending: PendingInvokeLabel[],
  stepIndex: number
): void {
  const index = pending.findIndex((entry) => entry.expectedStepIndex === stepIndex)
  if (index !== -1) {
    pending.splice(index, 1)
  }
}

export function takePendingInvokeLabel(
  pending: PendingInvokeLabel[],
  stepIndex?: number
): string | undefined {
  if (pending.length === 0) {
    return undefined
  }
  if (stepIndex !== undefined) {
    const exactIndex = pending.findIndex((entry) => entry.expectedStepIndex === stepIndex)
    if (exactIndex !== -1) {
      return pending.splice(exactIndex, 1)[0]?.label
    }
    const unindexed = pending.findIndex((entry) => entry.expectedStepIndex === undefined)
    if (unindexed !== -1) {
      return pending.splice(unindexed, 1)[0]?.label
    }
    return undefined
  }
  return pending.shift()?.label
}

export function parseParentTranscriptEntry(
  entry: TranscriptLine,
  lineEndOffset?: number,
  dedupe?: ParentMessageDedupe
): ParentTranscriptDirective[] {
  const directives: ParentTranscriptDirective[] = []
  const content = entry.content ?? ''
  if (entry.type === 'USER_INPUT') {
    directives.push({ kind: 'clear-pending-labels' })
    return directives
  }
  if (entry.type === 'PLANNER_RESPONSE') {
    directives.push({ kind: 'clear-pending-labels' })
    if (entry.tool_calls) {
      for (let idx = 0; idx < entry.tool_calls.length; idx += 1) {
        const call = entry.tool_calls[idx]
        if (call.name === 'invoke_subagent' && call.args) {
          const label =
            unquoteTranscriptArg(call.args.Role) ||
            unquoteTranscriptArg(call.args.TypeName) ||
            'Subagent'
          const expectedStepIndex =
            entry.step_index !== undefined ? entry.step_index + 1 + idx : undefined
          directives.push({
            kind: 'pending-label',
            label,
            ...(expectedStepIndex !== undefined ? { expectedStepIndex } : {})
          })
        } else if (call.name === 'send_message' && call.args) {
          const recipient = unquoteTranscriptArg(call.args.Recipient).trim()
          if (recipient) {
            directives.push({ kind: 'wake', id: recipient })
          }
        } else if (call.name === 'manage_subagents' && call.args) {
          const action = unquoteTranscriptArg(call.args.Action)
          if (action === 'kill_all') {
            directives.push(stopAllDirective(lineEndOffset))
          } else if (action === 'kill') {
            const ids = new Set(
              [...unquoteTranscriptArg(call.args.ConversationIds).matchAll(/[0-9a-f-]{36}/gi)].map(
                (match) => match[0]
              )
            )
            if (ids.size > 0) {
              directives.push({ kind: 'stop-ids', ids })
            }
          }
        }
      }
    }
  } else if (entry.type === 'GENERIC') {
    const marker = SPAWN_RESULT_LINE.exec(content)
    const id = marker
      ? /"conversationId"\s*:\s*"([^"]+)"/.exec(content.slice(marker.index + marker[0].length))?.[1]
      : undefined
    if (id) {
      directives.push({
        kind: 'spawned',
        id,
        ...(entry.step_index !== undefined ? { stepIndex: entry.step_index } : {})
      })
    } else if (entry.step_index !== undefined) {
      directives.push({ kind: 'tool-result-settled', stepIndex: entry.step_index })
    }
  } else if (entry.type === 'SYSTEM_MESSAGE' && content) {
    const { sender, timestamp, body } = parseSystemMessageEnvelope(content)
    const directive = parseAntigravityMessageDirective({ sender, body, lineEndOffset })
    if (directive) {
      const key = dedupe ? messageDirectiveDedupeKey(timestamp, sender, directive) : undefined
      if (!dedupe || consumeOrRecordMessageDedupe(dedupe, 'transcript', key)) {
        directives.push(directive)
      }
    }
  }
  return directives
}
