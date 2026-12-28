import {
  dshTodoInput,
  isDshTaskItem
} from '#shared/agent-session/journal/agent-session-journal-task-list'
import type {
  AgentJournalRenderItem,
  AgentJournalStatusItem,
  AgentJournalToolCallItem
} from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { boundJournalKeyComponent } from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { isRuntimePathAbsolute } from '#shared/file-access/cross-platform-path'
import { isRasterImagePath } from '#shared/file-preview/file-preview-kind'
import { BOT_SENT_FILES_FRAME_KIND } from '#shared/bots/connectors/bot-sent-files'
import { BOT_CREATE_OFFER_DESTINATION_FRAME_KIND } from '../../../../../shared/bots/create/bot-proposal'
import { CODEX_AUTO_REVIEW_COMPLETED_FRAME } from '../../../../../shared/agent-session/requests/approvals/codex-auto-review-denial'
import { ANTIGRAVITY_PREDICTION_PERMISSION_DENIED_FRAME_KIND } from '../../../../../shared/agent-session/failures/agent-session-failure'
import { isTaskListProviderFrame } from '../../../../../shared/native-chat/input/task-lists/native-chat-task-list-frames'
import { HOME_ROTATION_FRAME_KIND } from '#shared/agent-session/journal/previous-home-note'
import { AGENT_ACCOUNT_SWITCH_FRAME_KIND } from '../../../../../shared/native-chat/transcript/notices/agent-account-switch-notice'
import { AGENT_PERMISSION_NEXT_MESSAGE_FRAME_KIND } from '../../../../../shared/native-chat/transcript/notices/agent-permission-next-message-notice'
import { BOT_OFFLINE_SKILLS_FRAME_KIND } from '#shared/native-chat/transcript/notices/bot-offline-skills-notice'
import { CLAUDE_MODEL_FALLBACK_FRAME_KIND } from '../../../../../shared/native-chat/transcript/notices/claude-model-fallback'
import { CLAUDE_SUCCESS_RESULT_FRAME_KIND } from '../../../../../shared/native-chat/transcript/notices/claude-unchecked-actions-result'
import { CODEX_MODEL_REROUTE_FRAME_KIND } from '../../../../../shared/native-chat/transcript/notices/codex-model-reroute'
import {
  CLAUDE_LOCAL_COMMAND_OUTPUT_FRAME_KIND,
  isWordlessProviderFrame
} from '../../../../../shared/native-chat/transcript/notices/native-chat-provider-frame-summary'
import { unwrapBeginPatch } from '../../../../../shared/native-chat/tools/native-chat-begin-patch'
import { carriesFileEdit } from '../../../../../shared/native-chat/tools/native-chat-diff'
import { utf8Head } from '../../../agent-session-journal/item-lifecycle/journal-payload-bounds'
import {
  BOUNDED_FRAME_CONTENT_BUDGET_BYTES,
  measureHistoryItem,
  type HistoryItemForm,
  oversizedHistoryItem
} from './agent-session-history-page-bounds'
import {
  savedImagesForShortenedInput,
  shortenedAgentJournalItem
} from './agent-session-item-wire-form'
import { jsonBytes } from './json-string-shortening'
import { isPlainRecord } from '../../../../../shared/validation/plain-record'

/** Reserve room for several rows per page. */
export const BOUNDED_FRAME_ROW_BYTES = BOUNDED_FRAME_CONTENT_BUDGET_BYTES / 8
/** Largest edit input sure to reach every client whole; the other half is room for the rest of the row. */
export const MAX_PRESERVED_EDIT_INPUT_BYTES = BOUNDED_FRAME_ROW_BYTES / 2

/** Mobile settled tool output head; tapping "Show full output" hydrates via agentSession.item. */
export const MOBILE_SETTLED_TOOL_OUTPUT_HEAD_BYTES = 256
export const MOBILE_DIAGNOSTIC_PROVIDER_FRAME_HEAD_BYTES = 512
export const MOBILE_TOOL_INPUT_STRING_BYTES = 512

const ELLIPSIS = '…'
const ELLIPSIS_BYTES = Buffer.byteLength(ELLIPSIS, 'utf8')
const MAX_TOOL_INPUT_DEPTH = 32
const TASK_LIST_TOOL_NAMES = new Set(['todowrite', 'update_plan', 'update_steps'])
const PRESERVED_TOOL_INPUT_KEYS = new Set(
  'file_path filePath path notebook_path directory url Url query pattern description TargetFile AbsolutePath DirectoryPath SearchPath TaskId Action'.split(
    ' '
  )
)
const SEMANTIC_PROVIDER_FRAMES = new Set([
  `claude:${CLAUDE_MODEL_FALLBACK_FRAME_KIND}`,
  `claude:${CLAUDE_LOCAL_COMMAND_OUTPUT_FRAME_KIND}`,
  `codex:${CODEX_MODEL_REROUTE_FRAME_KIND}`,
  `codex:${CODEX_AUTO_REVIEW_COMPLETED_FRAME}`,
  `orca:${HOME_ROTATION_FRAME_KIND}`,
  `orca:${AGENT_ACCOUNT_SWITCH_FRAME_KIND}`,
  `orca:${AGENT_PERMISSION_NEXT_MESSAGE_FRAME_KIND}`,
  `orca:${BOT_OFFLINE_SKILLS_FRAME_KIND}`,
  `orca:${BOT_CREATE_OFFER_DESTINATION_FRAME_KIND}`,
  `orca:${BOT_SENT_FILES_FRAME_KIND}`
])

function exceedsUtf8Bytes(text: string, maxBytes: number): boolean {
  return text.length * 3 > maxBytes && Buffer.byteLength(text, 'utf8') > maxBytes
}

function capInputString(value: string): string {
  if (!exceedsUtf8Bytes(value, MOBILE_TOOL_INPUT_STRING_BYTES)) {
    return value
  }
  return `${utf8Head(value, MOBILE_TOOL_INPUT_STRING_BYTES - ELLIPSIS_BYTES)}${ELLIPSIS}`
}

function isPreservedInputKey(key: string): boolean {
  return key === 'id' || key.endsWith('Id') || PRESERVED_TOOL_INPUT_KEYS.has(key)
}

function compactInputValue(value: unknown, key: string, depth = 0): unknown {
  if (typeof value === 'string') {
    if (depth === 1 && (key === 'target_file' || key === 'target_directory')) {
      // Reserve half the row for other fields.
      const oversized = exceedsUtf8Bytes(value, MAX_PRESERVED_EDIT_INPUT_BYTES)
      if (key === 'target_directory') {
        return oversized ? undefined : value
      }
      // Older phones read images by suffix. An empty target also blocks fallback to a different file.
      return oversized ||
        (exceedsUtf8Bytes(value, MOBILE_TOOL_INPUT_STRING_BYTES) &&
          isRuntimePathAbsolute(value) &&
          isRasterImagePath(value))
        ? ''
        : value
    }
    return key && isPreservedInputKey(key) ? value : capInputString(value)
  }
  if (typeof value !== 'object' || value === null) {
    return value
  }
  if (depth >= MAX_TOOL_INPUT_DEPTH) {
    return ELLIPSIS
  }
  if (Array.isArray(value)) {
    let changed = false
    const next = value.map((entry) => {
      const compacted = compactInputValue(entry, '', depth + 1)
      changed ||= compacted !== entry
      return compacted
    })
    return changed ? next : value
  }
  const entries = Object.entries(value)
  let changed = false
  const next = entries.map(([entryKey, entryValue]) => {
    const compacted = compactInputValue(entryValue, entryKey, depth + 1)
    changed ||= compacted !== entryValue
    return [entryKey, compacted] as const
  })
  return changed ? Object.fromEntries(next) : value
}

function preservesToolInput(body: AgentJournalToolCallItem): boolean {
  if (
    carriesFileEdit(body.name, body.input) ||
    body.name === 'Diff' ||
    TASK_LIST_TOOL_NAMES.has(body.name.trim().toLowerCase())
  ) {
    return true
  }
  if (isPlainRecord(body.input) && Array.isArray(body.input.changes)) {
    return true
  }
  return unwrapBeginPatch(body.input) !== null
}

function compactToolInput(body: AgentJournalToolCallItem): unknown {
  if (preservesToolInput(body)) {
    return body.input
  }
  if (typeof body.input === 'string') {
    if (!exceedsUtf8Bytes(body.input, MOBILE_TOOL_INPUT_STRING_BYTES)) {
      return body.input
    }
    if (body.input.trimStart().startsWith('{')) {
      try {
        const parsed: unknown = JSON.parse(body.input)
        if (isPlainRecord(parsed)) {
          if (Array.isArray(parsed.changes)) {
            return body.input
          }
          const compacted = compactInputValue(parsed, '')
          return compacted === parsed ? body.input : JSON.stringify(compacted)
        }
      } catch {
        // Fall through to plain-string capping for non-JSON command strings.
      }
    }
    return capInputString(body.input)
  }
  return compactInputValue(body.input, '')
}

function isSemanticProviderFrame(body: AgentJournalStatusItem): boolean {
  const frame = body.providerFrame
  if (!frame) {
    return false
  }
  return (
    isTaskListProviderFrame(frame) ||
    frame.kind === 'failure-notice' ||
    frame.kind === ANTIGRAVITY_PREDICTION_PERMISSION_DENIED_FRAME_KIND ||
    SEMANTIC_PROVIDER_FRAMES.has(`${frame.provider}:${frame.kind}`) ||
    (frame.provider === 'claude' &&
      frame.kind === CLAUDE_SUCCESS_RESULT_FRAME_KIND &&
      body.tone === 'error')
  )
}

function withBoundedFrameHead(
  item: AgentJournalRenderItem,
  body: AgentJournalStatusItem,
  head: string
): AgentJournalRenderItem {
  const frame = body.providerFrame!
  return {
    ...item,
    body: {
      ...body,
      providerFrame: { ...frame, payload: { ...frame.payload, head, truncated: true } }
    },
    shortened: true as const
  }
}

function compactMobileItem(
  item: AgentJournalRenderItem,
  planInput?: unknown
): AgentJournalRenderItem {
  const { body } = item
  if (body.kind === 'tool-call' && body.state !== 'running') {
    const output =
      body.name !== 'Diff' &&
      body.output &&
      exceedsUtf8Bytes(body.output.head, MOBILE_SETTLED_TOOL_OUTPUT_HEAD_BYTES)
        ? {
            ...body.output,
            head: utf8Head(body.output.head, MOBILE_SETTLED_TOOL_OUTPUT_HEAD_BYTES),
            truncated: true
          }
        : body.output
    const input = planInput ?? compactToolInput(body)
    if (output === body.output && input === body.input) {
      return item
    }
    return {
      ...item,
      body: {
        ...body,
        ...(output ? { output } : {}),
        input,
        ...savedImagesForShortenedInput(body, input)
      },
      shortened: true as const
    }
  }
  if (body.kind === 'status' && body.providerFrame && !isSemanticProviderFrame(body)) {
    const { head } = body.providerFrame.payload
    if (isWordlessProviderFrame(body)) {
      return head === '' ? item : withBoundedFrameHead(item, body, '')
    }
    if (exceedsUtf8Bytes(head, MOBILE_DIAGNOSTIC_PROVIDER_FRAME_HEAD_BYTES)) {
      return withBoundedFrameHead(
        item,
        body,
        utf8Head(head, MOBILE_DIAGNOSTIC_PROVIDER_FRAME_HEAD_BYTES)
      )
    }
  }
  return item
}

/** Bound marker identifiers so the fallback itself fits; omit provenance readers can do without. */
function oversizedFrameItem(item: AgentJournalRenderItem): AgentJournalRenderItem {
  const {
    providerParentRef: _provenance,
    agentId,
    parentAgentId,
    turnScope,
    ...marker
  } = oversizedHistoryItem(item)
  return {
    ...marker,
    ...(agentId === undefined ? {} : { agentId: boundJournalKeyComponent(agentId) }),
    ...(parentAgentId === undefined
      ? {}
      : { parentAgentId: boundJournalKeyComponent(parentAgentId) }),
    ...(turnScope?.kind === 'turn'
      ? { turnScope: { kind: 'turn', turnItemId: boundJournalKeyComponent(turnScope.turnItemId) } }
      : turnScope === undefined
        ? {}
        : { turnScope })
  }
}

function compactOversizedTaskPlan(
  item: AgentJournalRenderItem,
  plan: Record<string, unknown>
): AgentJournalRenderItem {
  const input = compactInputValue(plan, '')
  return compactMobileItem(
    input === plan || item.body.kind !== 'tool-call'
      ? item
      : { ...item, body: { ...item.body, taskInputShortened: true } },
    input
  )
}

// Compact labels known not to fit before passing a repaired row through the desktop fitter.
export function compactRecoveredDshPlan(
  item: AgentJournalRenderItem,
  plan: Record<string, unknown>
): AgentJournalRenderItem {
  let length = 0
  if (Array.isArray(plan.todos)) {
    for (const task of plan.todos) {
      length += task.content.length
      if (length > BOUNDED_FRAME_ROW_BYTES) {
        return compactOversizedTaskPlan(item, plan)
      }
    }
  }
  return item
}

// Revision objects are immutable, so readers/subscribers may reuse the bounded form.
const bounded = new WeakMap<AgentJournalRenderItem, HistoryItemForm>()

export function boundedFrameItem(formed: HistoryItemForm): HistoryItemForm {
  const { item, bytes } = formed
  let result = bounded.get(item)
  if (result === undefined) {
    const input =
      item.body.kind === 'tool-call' &&
      item.body.state !== 'running' &&
      isDshTaskItem(item.itemId, item.body.name)
        ? item.body.input
        : undefined
    const plan = input === undefined ? null : dshTodoInput(input)
    let compacted = compactMobileItem(item, plan ? input : undefined)
    // A clipping ellipsis must not turn a blank DSH label into a valid task.
    if (
      input !== undefined &&
      !plan &&
      compacted.body.kind === 'tool-call' &&
      compacted.body.input !== input &&
      dshTodoInput(compacted.body.input)
    ) {
      compacted = compactMobileItem(item, input)
    }
    let compactedBytes = compacted === item ? bytes : jsonBytes(compacted)
    // Cap oversized task labels before trying to fit the whole row.
    if (plan && compactedBytes > BOUNDED_FRAME_ROW_BYTES && item.body.kind === 'tool-call') {
      compacted = compactOversizedTaskPlan(item, plan)
      compactedBytes = jsonBytes(compacted)
    }
    const fitted =
      shortenedAgentJournalItem(compacted, BOUNDED_FRAME_ROW_BYTES, compactedBytes) ??
      oversizedFrameItem(compacted)
    result =
      fitted === item
        ? formed
        : fitted === compacted
          ? { item: compacted, bytes: compactedBytes }
          : measureHistoryItem(fitted)
    bounded.set(item, result)
    bounded.set(result.item, result)
  }
  return result
}
