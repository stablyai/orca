// Codecs for Antigravity parent/child transcript JSONL steps and ACP child SessionUpdates.

import { basename } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import type { ToolKind } from '../acp/generated/acp-protocol.generated'
import {
  emptyFileTail,
  readAppendedLinesResult,
  type FileTail,
  type FileTailReadStatus
} from './antigravity-brain-paths'

const MAX_TITLE_PREVIEW_CHARS = 80
const HYDRATE_CHUNK_BYTES = 2 * 1024 * 1024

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
  multi_edit: 'edit',
  replace_file_content: 'edit',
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

function formatChildToolTitle(name: string, args: Record<string, unknown>): string {
  if (name === 'run_command' && typeof args.CommandLine === 'string' && args.CommandLine.trim()) {
    return clipText(args.CommandLine, MAX_TITLE_PREVIEW_CHARS)
  }
  const filePath =
    (typeof args.Path === 'string' && args.Path) || (typeof args.path === 'string' && args.path)
  if (filePath) {
    return `${name} ${basename(filePath)}`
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

export async function hydrateChildDependentsBeforeOffset(
  transcriptPath: string,
  endOffset: number,
  onEntry: (entry: TranscriptLine) => void
): Promise<{ status: 'hydrated'; remainder: Buffer } | { status: 'missing' | 'unobserved' }> {
  if (endOffset <= 0) {
    return { status: 'hydrated', remainder: Buffer.alloc(0) }
  }
  const scanTail = emptyFileTail()
  while (scanTail.offset < endOffset) {
    const remaining = Math.min(endOffset - scanTail.offset, HYDRATE_CHUNK_BYTES)
    const prevOffset = scanTail.offset
    const { lines, status } = await readAppendedLinesResult(transcriptPath, scanTail, remaining)
    if (status === 'missing' || status === 'unobserved') {
      return { status }
    }
    for (const entry of parseTranscriptLines(lines)) {
      onEntry(entry)
    }
    if (scanTail.offset <= prevOffset || scanTail.offset >= scanTail.size) {
      break
    }
  }
  return { status: 'hydrated', remainder: scanTail.remainder }
}

export async function drainChildTranscript(
  transcriptPath: string,
  childId: string,
  tail: FileTail,
  stepCursor: number,
  onEntry?: (entry: TranscriptLine) => void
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
    onEntry?.(entry)
    addedTokens +=
      (entry.input_tokens ?? 0) + (entry.cache_read_tokens ?? 0) + (entry.output_tokens ?? 0)
    // agy appends a content-less SYSTEM_SDK message after a reply; it brings no new work.
    if (entry.type === 'SYSTEM_MESSAGE' && !entry.content) {
      continue
    }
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
