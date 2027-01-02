// Parent transcript directive parsing and pending invoke-label queue helpers for Antigravity child sessions.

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
  | { kind: 'tool-result-settled'; stepIndex: number; createdAt?: string }
  | { kind: 'spawned'; id: string; createdAt?: string; stepIndex?: number }
  | { kind: 'child-message'; id: string }
  | { kind: 'pending-wake'; id: string; expectedStepIndex: number }
  | { kind: 'idle'; id: string }
  | { kind: 'failed'; id: string; error?: string }
  | { kind: 'stop-all'; endOffset?: number }
  | { kind: 'server-restart'; endOffset?: number }
  | { kind: 'stop-commands'; stoppedAt: number }
  | { kind: 'stop-ids'; ids: ReadonlySet<string> }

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
  body: string
  timestamp?: string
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
  const body =
    contentIndex === -1
      ? ''
      : stripSystemMessageClose(content.slice(headerStart + contentIndex + ' content='.length))
  return { sender, body, timestamp: /\btimestamp=(\S+)/.exec(header)?.[1] }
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

type TranscriptToolCall = NonNullable<TranscriptLine['tool_calls']>[number]

/** What a planner's tool call announces; its result is due at `expectedStepIndex`. */
function toolCallDirective(
  call: TranscriptToolCall,
  expectedStepIndex: number | undefined,
  lineEndOffset: number | undefined
): ParentTranscriptDirective | null {
  const { name, args } = call
  if (!args) {
    return null
  }
  if (name === 'invoke_subagent') {
    const label =
      unquoteTranscriptArg(args.Role) || unquoteTranscriptArg(args.TypeName) || 'Subagent'
    return {
      kind: 'pending-label',
      label,
      ...(expectedStepIndex !== undefined ? { expectedStepIndex } : {})
    }
  }
  if (name === 'send_message') {
    const id = unquoteTranscriptArg(args.Recipient).trim()
    return id && expectedStepIndex !== undefined
      ? { kind: 'pending-wake', id, expectedStepIndex }
      : null
  }
  if (name === 'manage_subagents') {
    const action = unquoteTranscriptArg(args.Action)
    if (action === 'kill_all') {
      return stopAllDirective(lineEndOffset)
    }
    if (action === 'kill') {
      const ids = unquoteTranscriptArg(args.ConversationIds).match(/[0-9a-f-]{36}/gi)
      return ids ? { kind: 'stop-ids', ids: new Set(ids) } : null
    }
  }
  return null
}

function toolResultDirectives(entry: TranscriptLine, content: string): ParentTranscriptDirective[] {
  const { step_index: stepIndex, created_at: createdAt } = entry
  const marker = SPAWN_RESULT_LINE.exec(content)
  const id = marker
    ? /"conversationId"\s*:\s*"([^"]+)"/.exec(content.slice(marker.index + marker[0].length))?.[1]
    : undefined
  if (id) {
    return [{ kind: 'spawned', createdAt, id, ...(stepIndex !== undefined ? { stepIndex } : {}) }]
  }
  return stepIndex !== undefined ? [{ kind: 'tool-result-settled', stepIndex, createdAt }] : []
}

function systemMessageDirectives(
  entry: TranscriptLine,
  content: string,
  lineEndOffset: number | undefined,
  caughtUpAt: number | undefined
): ParentTranscriptDirective[] {
  const message = parseSystemMessageEnvelope(content)
  const notices = parseParentMessage(message, lineEndOffset)
  // Only an explicit system notice covers commands. manage_subagents kill_all stops the roster.
  if (
    (notices[0]?.kind === 'server-restart' || notices[0]?.kind === 'stop-all') &&
    /^(?:\[Notice\]\s*)?All your subagents and background tasks have been stopped\b/.test(
      message.body.trimStart()
    )
  ) {
    const stamp = Date.parse(message.timestamp ?? '')
    const at = Number.isFinite(stamp) ? stamp : Date.parse(entry.created_at ?? '')
    const stoppedAt = Number.isFinite(at) ? at : caughtUpAt
    if (stoppedAt !== undefined) {
      notices.push({ kind: 'stop-commands', stoppedAt })
    }
  }
  return notices
}

export function parseParentTranscriptEntry(
  entry: TranscriptLine,
  lineEndOffset?: number,
  caughtUpAt?: number
): ParentTranscriptDirective[] {
  const content = entry.content ?? ''
  if (entry.type === 'USER_INPUT') {
    return [{ kind: 'clear-pending-labels' }]
  }
  if (entry.type === 'PLANNER_RESPONSE') {
    const directives: ParentTranscriptDirective[] = [{ kind: 'clear-pending-labels' }]
    const calls = entry.tool_calls ?? []
    for (let index = 0; index < calls.length; index += 1) {
      const expectedStepIndex =
        entry.step_index !== undefined ? entry.step_index + 1 + index : undefined
      const directive = toolCallDirective(calls[index], expectedStepIndex, lineEndOffset)
      if (directive) {
        directives.push(directive)
      }
    }
    return directives
  }
  if (entry.type === 'GENERIC') {
    return toolResultDirectives(entry, content)
  }
  if (entry.type === 'SYSTEM_MESSAGE' && content) {
    return systemMessageDirectives(entry, content, lineEndOffset, caughtUpAt)
  }
  return []
}

export function parseParentMessage(
  { sender, body }: { sender?: string; body: string },
  lineEndOffset?: number
): ParentTranscriptDirective[] {
  const directives: ParentTranscriptDirective[] = []
  if (sender || body) {
    if (sender && sender.toLowerCase() !== 'system') {
      directives.push({ kind: 'child-message', id: sender })
    } else {
      const idleId = /Subagent\s+([A-Za-z0-9-]+)\s+has gone idle\./i.exec(body)?.[1]
      if (idleId) {
        directives.push({ kind: 'idle', id: idleId })
      } else if (body.includes('stopped due to server restart')) {
        directives.push({ kind: 'server-restart', endOffset: lineEndOffset })
      } else if (
        body.includes('All your subagents and background tasks have been stopped') ||
        body.includes('stopped due to user force cancellation')
      ) {
        directives.push(stopAllDirective(lineEndOffset))
      } else if (sender?.toLowerCase() === 'system') {
        const failed = SUBAGENT_ERROR_NOTICE.exec(body)
        if (failed) {
          const error = failed[2]?.trim() || undefined
          directives.push({ kind: 'failed', id: failed[1], ...(error ? { error } : {}) })
        }
      }
    }
  }
  return directives
}
