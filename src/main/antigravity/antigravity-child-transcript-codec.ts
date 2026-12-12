// Codecs for Antigravity parent/child transcript JSONL steps and ACP child SessionUpdates.

import { basename } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import type { ToolKind } from '../acp/generated/acp-protocol.generated'
import {
  readAppendedLinesResult,
  type FileTail,
  type FileTailReadStatus
} from './antigravity-brain-paths'

const MAX_TITLE_PREVIEW_CHARS = 80
// Line-anchored so a file view or grep hit quoting the phrase is not read as a spawn.
const SPAWN_RESULT_LINE = /^Created the following subagent:/m

const CHILD_TRIGGER_TOOLS = new Set([
  'swarm',
  'invoke_subagent',
  'send_message',
  'manage_subagents',
  'post_message',
  'swarm_wait'
])

const rootToolUpdateSchema = lazyZodSchema(() =>
  z.looseObject({
    sessionUpdate: z.enum(['tool_call', 'tool_call_update']),
    name: z.string().optional(),
    title: z.string().optional()
  })
)

const transcriptToolCallSchema = lazyZodSchema(() =>
  z.looseObject({
    name: z.string().optional(),
    args: z.record(z.string(), z.unknown()).optional()
  })
)

export const transcriptLineSchema = lazyZodSchema(() =>
  z.looseObject({
    step_index: z.number().int().nonnegative().optional(),
    type: z.string().optional(),
    status: z.string().optional(),
    created_at: z.string().optional(),
    model: z.string().optional(),
    input_tokens: z.number().int().nonnegative().optional(),
    cache_read_tokens: z.number().int().nonnegative().optional(),
    output_tokens: z.number().int().nonnegative().optional(),
    content: z.string().optional(),
    thinking: z.string().optional(),
    tool_calls: z.array(transcriptToolCallSchema).optional()
  })
)

export type TranscriptLine = z.infer<typeof transcriptLineSchema>

export type ParentTranscriptDirective =
  | { kind: 'clear-pending-labels' }
  | { kind: 'pending-label'; label: string; expectedStepIndex?: number }
  | { kind: 'tool-result-settled'; stepIndex: number }
  | { kind: 'spawned'; id: string; stepIndex?: number }
  | { kind: 'child-message'; id: string }
  | { kind: 'wake'; id: string }
  | { kind: 'idle'; id: string }
  | { kind: 'stop-all'; endOffset?: number }
  | { kind: 'stop-ids'; ids: ReadonlySet<string> }

export function parseTranscriptLine(line: string): TranscriptLine | null {
  try {
    const parsed = transcriptLineSchema.safeParse(JSON.parse(line))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

export function parseTranscriptLines(lines: readonly string[]): TranscriptLine[] {
  return lines.flatMap((line) => {
    const entry = parseTranscriptLine(line)
    return entry ? [entry] : []
  })
}

export function unquoteTranscriptArg(value: unknown): string {
  if (typeof value !== 'string') {
    return value === undefined || value === null ? '' : String(value)
  }
  const trimmed = value.trim()
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      const parsed: unknown = JSON.parse(trimmed)
      if (typeof parsed === 'string') {
        return parsed
      }
    } catch {
      return trimmed.slice(1, -1)
    }
  }
  return trimmed.startsWith('"') ? trimmed.slice(1) : trimmed
}

function unquoteArgsRecord(args: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!args) {
    return {}
  }
  const normalized: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(args)) {
    normalized[key] = typeof value === 'string' ? unquoteTranscriptArg(value) : value
  }
  return normalized
}

const TOOL_KIND_BY_NAME: Readonly<Record<string, ToolKind>> = {
  run_command: 'execute',
  read_file: 'read',
  view_file: 'read',
  list_dir: 'read',
  edit_file: 'edit',
  write_file: 'edit',
  write_to_file: 'edit',
  multi_edit: 'edit',
  replace_file_content: 'edit',
  multi_replace_file_content: 'edit',
  grep_search: 'search',
  find_by_name: 'search',
  search_web: 'search'
}

const inferToolKind = (name: string): ToolKind =>
  Object.hasOwn(TOOL_KIND_BY_NAME, name) ? TOOL_KIND_BY_NAME[name] : 'other'

function clipText(text: string, maxChars: number): string {
  const singleLine = text.replace(/\s+/g, ' ').trim()
  return singleLine.length > maxChars
    ? `${singleLine.slice(0, Math.max(0, maxChars - 1))}…`
    : singleLine
}

const CHILD_TOOL_PATH_KEYS = [
  'Path',
  'AbsolutePath',
  'TargetFile',
  'DirectoryPath',
  'path',
  'file_path'
] as const

function firstPathArg(args: Record<string, unknown>): string | undefined {
  for (const key of CHILD_TOOL_PATH_KEYS) {
    const value = args[key]
    if (typeof value === 'string' && value.trim()) {
      return value.trim()
    }
  }
  return undefined
}

function formatChildToolTitle(name: string, args: Record<string, unknown>): string {
  if (name === 'run_command' && typeof args.CommandLine === 'string' && args.CommandLine.trim()) {
    return clipText(args.CommandLine, MAX_TITLE_PREVIEW_CHARS)
  }
  const filePath = firstPathArg(args)
  if (filePath) {
    return `${name} ${basename(filePath) || filePath}`
  }
  if (name === 'post_message' && typeof args.text === 'string' && args.text.trim()) {
    return `post_message ${clipText(args.text, MAX_TITLE_PREVIEW_CHARS)}`
  }
  return name
}

export function isChildTriggerUpdate(update: unknown): boolean {
  const parsed = rootToolUpdateSchema.safeParse(update)
  if (!parsed.success) {
    return false
  }
  const name = parsed.data.name?.trim()
  if (name && CHILD_TRIGGER_TOOLS.has(name)) {
    return true
  }
  const title = parsed.data.title?.trim()
  return title?.startsWith('Run ') === true && CHILD_TRIGGER_TOOLS.has(title.slice(4).trim())
}

const stopAllDirective = (endOffset?: number): ParentTranscriptDirective =>
  endOffset === undefined ? { kind: 'stop-all' } : { kind: 'stop-all', endOffset }

export function parseParentTranscriptEntry(
  entry: TranscriptLine,
  lineEndOffset?: number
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
    const idleId = /Subagent\s+([A-Za-z0-9-]+)\s+has gone idle\./i.exec(content)?.[1]
    if (idleId) {
      directives.push({ kind: 'idle', id: idleId })
    } else if (
      content.includes('All your subagents and background tasks have been stopped') ||
      content.includes('stopped due to user force cancellation') ||
      content.includes('stopped due to server restart')
    ) {
      directives.push(stopAllDirective(lineEndOffset))
    } else {
      const senderId = /\[Message\][^\n]*\bsender=([A-Za-z0-9-]+)(?=\s|$)/.exec(content)?.[1]
      if (senderId && senderId.toLowerCase() !== 'system') {
        directives.push({ kind: 'child-message', id: senderId })
      }
    }
  }
  return directives
}

export function buildChildStepUpdates(
  childId: string,
  stepIndex: number,
  entry: TranscriptLine
): Record<string, unknown>[] {
  const updates: Record<string, unknown>[] = []
  // Children share step indexes, and the timeline keys text by message id alone.
  const messageId = `${childId}:step-${stepIndex}`
  if (entry.thinking?.trim()) {
    updates.push({
      sessionUpdate: 'agent_thought_chunk',
      messageId,
      content: { type: 'text', text: entry.thinking }
    })
  }
  if (entry.tool_calls && entry.tool_calls.length > 0) {
    for (let idx = 0; idx < entry.tool_calls.length; idx += 1) {
      const call = entry.tool_calls[idx]
      const name = call.name?.trim() || 'tool'
      const args = unquoteArgsRecord(call.args)
      updates.push({
        sessionUpdate: 'tool_call',
        toolCallId: `${childId}:s${stepIndex}:${idx}`,
        name,
        title: formatChildToolTitle(name, args),
        kind: inferToolKind(name),
        status: 'completed',
        rawInput: args
      })
    }
  }
  if (entry.content?.trim()) {
    updates.push({
      sessionUpdate: 'agent_message_chunk',
      messageId,
      content: { type: 'text', text: entry.content }
    })
  }
  return updates
}

export async function drainChildTranscript(
  transcriptPath: string,
  childId: string,
  tail: FileTail,
  stepCursor: number
): Promise<{
  addedTokens: number
  nextStepCursor: number
  updates: Record<string, unknown>[]
  turnEnded?: boolean
  readStatus: FileTailReadStatus
}> {
  const { lines, status: readStatus } = await readAppendedLinesResult(transcriptPath, tail)
  let addedTokens = 0
  let nextStepCursor = stepCursor
  let turnEnded: boolean | undefined
  const updates: Record<string, unknown>[] = []
  for (const entry of parseTranscriptLines(lines)) {
    addedTokens +=
      (entry.input_tokens ?? 0) + (entry.cache_read_tokens ?? 0) + (entry.output_tokens ?? 0)
    if (entry.type !== 'PLANNER_RESPONSE') {
      turnEnded = false
      continue
    }
    const stepIndex = entry.step_index ?? nextStepCursor
    nextStepCursor = Math.max(nextStepCursor, stepIndex + 1)
    turnEnded = entry.status !== 'RUNNING' && (!entry.tool_calls || entry.tool_calls.length === 0)
    updates.push(...buildChildStepUpdates(childId, stepIndex, entry))
  }
  return { addedTokens, nextStepCursor, updates, turnEnded, readStatus }
}
