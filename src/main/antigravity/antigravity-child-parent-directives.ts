// Parent transcript directive parsing and pending invoke-label queue helpers for Antigravity child sessions.

import { isSafeAntigravityConversationId } from './antigravity-brain-paths'
import { unquoteTranscriptArg, type TranscriptLine } from './antigravity-child-transcript-codec'

const MAX_PENDING_INVOKE_LABELS = 64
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
  | {
      kind: 'stop-all'
      endOffset?: number
      ignoreTranscriptFence?: true
      appliedTimestamp?: string
    }
  | { kind: 'stop-ids'; ids: ReadonlySet<string> }

export function normalizeAntigravityMessageTimestamp(timestamp?: string): string | undefined {
  const trimmed = timestamp?.trim()
  return trimmed ? trimmed.replace(/\.\d+(?=(?:Z|[+-]\d{2}:\d{2})$)/i, '') : undefined
}

const stopAllDirective = (
  endOffset?: number,
  ignoreTranscriptFence?: true,
  appliedTimestamp?: string
): ParentTranscriptDirective => ({
  kind: 'stop-all',
  ...(endOffset !== undefined ? { endOffset } : {}),
  ...(ignoreTranscriptFence ? { ignoreTranscriptFence: true } : {}),
  ...(appliedTimestamp !== undefined ? { appliedTimestamp } : {})
})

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
  const timestamp = /\btimestamp=([^\s]+)/.exec(header)?.[1]
  const body =
    contentIndex === -1
      ? ''
      : stripSystemMessageClose(content.slice(headerStart + contentIndex + ' content='.length))
  return { sender, timestamp, body }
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

export function parseAntigravityMessageDirective(input: {
  sender?: string
  body: string
  timestamp?: string
  lineEndOffset?: number
  ignoreTranscriptFence?: true
  requireExplicitSender?: boolean
}): ParentTranscriptDirective | null {
  const sender = input.sender?.trim()
  const lowerSender = sender?.toLowerCase()
  if (input.requireExplicitSender && !sender) {
    return null
  }
  if (sender && lowerSender !== 'system') {
    if (lowerSender === 'user' || !isSafeAntigravityConversationId(sender)) {
      return null
    }
    return { kind: 'child-message', id: sender }
  }
  const body = input.body
  const idleId = /Subagent\s+([A-Za-z0-9-]+)\s+has gone idle\./i.exec(body)?.[1]
  if (idleId) {
    return { kind: 'idle', id: idleId }
  }
  if (
    body.includes('All your subagents and background tasks have been stopped') ||
    body.includes('stopped due to user force cancellation') ||
    body.includes('stopped due to server restart')
  ) {
    return stopAllDirective(
      input.lineEndOffset,
      input.ignoreTranscriptFence,
      input.ignoreTranscriptFence
        ? normalizeAntigravityMessageTimestamp(input.timestamp)
        : undefined
    )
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

export function parseParentTranscriptEntry(
  entry: TranscriptLine,
  lineEndOffset?: number,
  consumeAppliedStopAll?: (timestamp?: string) => boolean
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
      if (directive.kind === 'stop-all' && consumeAppliedStopAll?.(timestamp)) {
        return directives
      }
      directives.push(directive)
    }
  }
  return directives
}

const MAX_APPLIED_STOP_ALL_TIMESTAMPS = 32

export function recordAppliedStopAllTimestamp(
  applied: Map<string, number>,
  timestamp?: string
): void {
  const key = normalizeAntigravityMessageTimestamp(timestamp)
  if (!key) {
    return
  }
  const next = (applied.get(key) ?? 0) + 1
  applied.delete(key)
  applied.set(key, next)
  while (applied.size > MAX_APPLIED_STOP_ALL_TIMESTAMPS) {
    const oldest = applied.keys().next().value
    if (oldest === undefined) {
      break
    }
    applied.delete(oldest)
  }
}

export function consumeAppliedStopAllTimestamp(
  applied: Map<string, number>,
  timestamp?: string
): boolean {
  const key = normalizeAntigravityMessageTimestamp(timestamp)
  if (!key) {
    return false
  }
  const remaining = applied.get(key)
  if (!remaining || remaining <= 0) {
    return false
  }
  if (remaining === 1) {
    applied.delete(key)
  } else {
    applied.set(key, remaining - 1)
  }
  return true
}
