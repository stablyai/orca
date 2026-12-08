// Mobile wire-diet trimming applied inside boundedFrameItem before the 72 KiB row cap.
// Keeps collapsed summaries, edit diffs, task lists, and all semantic provider frames intact
// while trimming collapsed tool outputs, non-semantic provider frames, and non-edit bulk inputs;
// tapping "Show full output" fetches the full stored detail via agentSession.item.

import type {
  AgentJournalBoundedPayload,
  AgentJournalItemBody,
  AgentJournalRenderItem,
  AgentJournalStatusItem,
  AgentJournalToolCallItem
} from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { EDIT_TOOL_NAMES } from '../../../../../shared/native-chat/tools/native-chat-diff'
import { isEditToolName } from '../../../../../shared/native-chat/tools/native-chat-edit-normalize'
import { unwrapLoginShellCommand } from '../../../../../shared/native-chat/tools/native-chat-tool-preview-prefix'
import {
  CLAUDE_LOCAL_COMMAND_OUTPUT_FRAME_KIND,
  CODEX_PLAN_UPDATED_FRAME_KIND,
  isWordlessProviderFrame
} from '../../../../../shared/native-chat/transcript/notices/native-chat-provider-frame-summary'
import { utf8Head } from '../../../agent-session-journal/item-lifecycle/journal-payload-bounds'

/** Settled tool outputs send a 256 B preview head (keeps 80-char lone summary & Write-created check); mobile hydrates full output on tap via agentSession.item. */
export const MOBILE_BOUNDED_TOOL_OUTPUT_HEAD_BYTES = 256

/** Toned diagnostic non-semantic provider frames keep a 512 B preview; wordless ones send empty head. */
export const MOBILE_BOUNDED_DIAGNOSTIC_FRAME_HEAD_BYTES = 512

/** Non-edit, non-task-list bulk tool-input leaf strings cap at 512 B while short label keys remain intact. */
export const MOBILE_BOUNDED_TOOL_INPUT_LEAF_BYTES = 512

/** Shell commands (excluding `*** Begin Patch` envelopes) keep 512 B for login-shell unwrapping and collapsed labels. */
export const MOBILE_BOUNDED_COMMAND_BYTES = 512

const TASK_LIST_TOOL_NAMES = new Set(['TodoWrite', 'update_plan', 'update_steps'])

/** Keys that drive collapsed mobile tool labels or file links (never truncated). */
const PRESERVED_TOOL_INPUT_KEYS = new Set([
  'file_path',
  'filePath',
  'path',
  'notebook_path',
  'paths',
  'url',
  'description',
  'query',
  'pattern',
  'directory',
  'TaskId',
  'Action',
  'Prompt',
  'steps'
])

const COMMAND_INPUT_KEYS = new Set(['command', 'cmd'])

const BEGIN_PATCH_MARKER = '*** Begin Patch'

/** Provider frames whose payload JSON mobile parses semantically and checks for `!truncated`. */
function isSemanticProviderFrame(
  body: AgentJournalStatusItem,
  frame: NonNullable<AgentJournalStatusItem['providerFrame']>
): boolean {
  const { provider, kind } = frame
  if (provider === 'claude') {
    return (
      kind === 'message:assistant:content:fallback' ||
      kind === CLAUDE_LOCAL_COMMAND_OUTPUT_FRAME_KIND ||
      kind.startsWith('message:result:')
    )
  }
  if (provider === 'orca') {
    return (
      kind === 'notice:account-switch' ||
      kind === 'notice:permission-next-message' ||
      kind === 'bot-create-offer:destination.v1'
    )
  }
  if (provider === 'codex') {
    return (
      kind === CODEX_PLAN_UPDATED_FRAME_KIND ||
      kind === 'notification:item/autoApprovalReview/completed'
    )
  }
  if (kind === 'failure-notice') {
    return body.text === 'Verification Required' || provider === 'antigravity'
  }
  return false
}

function clipBoundedPayload(
  payload: AgentJournalBoundedPayload,
  maxBytes: number
): AgentJournalBoundedPayload {
  if (maxBytes === 0) {
    if (payload.head.length === 0) {
      return payload
    }
    return { ...payload, head: '', truncated: true }
  }
  if (payload.head.length * 3 <= maxBytes || Buffer.byteLength(payload.head, 'utf8') <= maxBytes) {
    return payload
  }
  return {
    ...payload,
    head: utf8Head(payload.head, maxBytes),
    truncated: true
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isEditToolOrTaskList(name: string): boolean {
  return (
    EDIT_TOOL_NAMES.has(name) ||
    (isEditToolName(name) && name !== 'exec' && name !== 'shell' && name !== 'local_shell') ||
    TASK_LIST_TOOL_NAMES.has(name)
  )
}

function hasBeginPatchEnvelope(input: Record<string, unknown>): boolean {
  for (const key of COMMAND_INPUT_KEYS) {
    const val = input[key]
    if (typeof val === 'string' && val.includes(BEGIN_PATCH_MARKER)) {
      return true
    }
  }
  return false
}

function trimBulkString(value: string, maxBytes: number): { value: string; trimmed: boolean } {
  if (value.length * 3 <= maxBytes || Buffer.byteLength(value, 'utf8') <= maxBytes) {
    return { value, trimmed: false }
  }
  return { value: `${utf8Head(value, maxBytes)}…`, trimmed: true }
}

function trimBulkInputValue(
  value: unknown,
  maxBytes: number,
  depth: number
): { value: unknown; trimmed: boolean } {
  if (typeof value === 'string') {
    return trimBulkString(value, maxBytes)
  }
  if (depth >= 3) {
    return { value, trimmed: false }
  }
  if (Array.isArray(value)) {
    let trimmed = false
    const next = value.map((entry) => {
      const result = trimBulkInputValue(entry, maxBytes, depth + 1)
      if (result.trimmed) {
        trimmed = true
      }
      return result.value
    })
    return trimmed ? { value: next, trimmed: true } : { value, trimmed: false }
  }
  if (isPlainRecord(value)) {
    let trimmed = false
    const next: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(value)) {
      if (PRESERVED_TOOL_INPUT_KEYS.has(key)) {
        next[key] = entry
        continue
      }
      if (COMMAND_INPUT_KEYS.has(key) && typeof entry === 'string') {
        if (entry.includes(BEGIN_PATCH_MARKER)) {
          next[key] = entry
          continue
        }
        // Unwrap login-shell wrappers before clipping so removing the closing quote never hides the real command.
        const exceedsBudget =
          entry.length * 3 > MOBILE_BOUNDED_COMMAND_BYTES &&
          Buffer.byteLength(entry, 'utf8') > MOBILE_BOUNDED_COMMAND_BYTES
        const result = exceedsBudget
          ? trimBulkString(unwrapLoginShellCommand(entry), MOBILE_BOUNDED_COMMAND_BYTES)
          : { value: entry, trimmed: false }
        if (result.trimmed || result.value !== entry) {
          trimmed = true
        }
        next[key] = result.value
        continue
      }
      const result = trimBulkInputValue(entry, maxBytes, depth + 1)
      if (result.trimmed) {
        trimmed = true
      }
      next[key] = result.value
    }
    return trimmed ? { value: next, trimmed: true } : { value, trimmed: false }
  }
  return { value, trimmed: false }
}

function compactToolCallBody(body: AgentJournalToolCallItem): {
  body: AgentJournalToolCallItem
  shortened: boolean
} {
  // Keep running tool calls unclipped so live tool-output appends keep tracking their base.
  if (body.state === 'running') {
    return { body, shortened: false }
  }
  let shortened = false
  let output = body.output
  if (output) {
    const clipped = clipBoundedPayload(output, MOBILE_BOUNDED_TOOL_OUTPUT_HEAD_BYTES)
    if (clipped !== output) {
      output = clipped
      shortened = true
    }
  }
  let input = body.input
  if (!isEditToolOrTaskList(body.name) && isPlainRecord(input) && !hasBeginPatchEnvelope(input)) {
    const trimmed = trimBulkInputValue(input, MOBILE_BOUNDED_TOOL_INPUT_LEAF_BYTES, 0)
    if (trimmed.trimmed) {
      input = trimmed.value
      shortened = true
    }
  }
  if (!shortened) {
    return { body, shortened: false }
  }
  return {
    body: {
      ...body,
      ...(output === undefined ? {} : { output }),
      ...(input === undefined ? {} : { input })
    },
    shortened: true
  }
}

function compactStatusBody(body: AgentJournalStatusItem): {
  body: AgentJournalStatusItem
  shortened: boolean
} {
  const frame = body.providerFrame
  if (!frame || isSemanticProviderFrame(body, frame)) {
    return { body, shortened: false }
  }
  const limit = isWordlessProviderFrame(body) ? 0 : MOBILE_BOUNDED_DIAGNOSTIC_FRAME_HEAD_BYTES
  const payload = clipBoundedPayload(frame.payload, limit)
  if (payload === frame.payload) {
    return { body, shortened: false }
  }
  return {
    body: { ...body, providerFrame: { ...frame, payload } },
    shortened: true
  }
}

function compactBody(body: AgentJournalItemBody): {
  body: AgentJournalItemBody
  shortened: boolean
} {
  if (body.kind === 'tool-call') {
    return compactToolCallBody(body)
  }
  if (body.kind === 'status') {
    return compactStatusBody(body)
  }
  return { body, shortened: false }
}

/** Trim bulky settled tool outputs, non-semantic provider frames, and non-edit bulk tool inputs for mobile frames. */
export function mobileCompactBoundedItem(item: AgentJournalRenderItem): AgentJournalRenderItem {
  const result = compactBody(item.body)
  if (!result.shortened) {
    return item
  }
  return { ...item, body: result.body, shortened: true }
}
