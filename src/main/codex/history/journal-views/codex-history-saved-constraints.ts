import { isDeepStrictEqual } from 'node:util'
import type {
  AgentJournalItemBody,
  AgentJournalMessageItem,
  AgentJournalRenderItem,
  AgentJournalToolCallItem
} from '#shared/agent-session/journal/agent-session-journal-types'
import { formatCodexQuestionReplyBlocks } from '#shared/native-chat/transcript/codex-question-reply'
import {
  codexItemBody,
  codexMessageBlocks
} from '../../structured/items/codex-structured-item-translation'
import type { CodexThreadItem } from '../../structured/items/codex-thread-item-identity'
import { readRecord } from '../../app-server/codex-item-field-readers'
import {
  HISTORY_TOOL_CALL_TYPES,
  historyInvocationFields,
  STATUS_TRACKED_TOOL_TYPES
} from './codex-history-source-facts'
import { matchesViewedImageSource } from '../../structured/items/codex-viewed-image-source'
import { newHelperInvocation } from './codex-history-helper-import'
import { constrainToolResult } from './codex-history-saved-tool-result'

/** Saved presentation supplies only the constraints and sparse payload it actually retains. */
export function constrainSavedHistoryItem(
  saved: AgentJournalRenderItem | null,
  observed: CodexThreadItem,
  turnId?: string,
  sessionId?: string
): CodexThreadItem | null {
  if (!saved?.body) {
    return observed
  }
  const { body } = saved
  if (!savedKindAllowsType(body, observed.type) || contradictsProducer(saved, observed)) {
    return null
  }
  const item = { ...observed }
  if (body.kind === 'message' && !constrainMessage(item, body, sessionId)) {
    return null
  }
  if (body.kind === 'tool-call') {
    const fresh = newHelperInvocation(saved, item, turnId)
    if (fresh !== undefined) {
      return fresh
    }
    if (!constrainToolInvocation(item, body)) {
      return null
    }
    const ranByHelper = Boolean(saved.agentId) && item.type === 'commandExecution'
    if (
      STATUS_TRACKED_TOOL_TYPES.includes(item.type) &&
      !constrainToolResult(item, body, ranByHelper, turnId)
    ) {
      return null
    }
  }
  return item
}

function savedKindAllowsType(body: AgentJournalItemBody, type: string): boolean {
  if (body.kind === 'message') {
    return savedRoleAllowsType(body.role, type)
  }
  if (body.kind === 'tool-call') {
    return HISTORY_TOOL_CALL_TYPES.includes(type)
  }
  return body.kind !== 'diff' || type === 'fileChange'
}

function savedRoleAllowsType(role: AgentJournalMessageItem['role'], type: string): boolean {
  if (role === 'user') {
    return type === 'userMessage'
  }
  if (role === 'reasoning') {
    return type === 'reasoning'
  }
  if (role === 'assistant') {
    return ['agentMessage', 'imageView', 'imageGeneration'].includes(type)
  }
  return !['userMessage', 'agentMessage', 'reasoning'].includes(type)
}

function contradictsProducer(saved: AgentJournalRenderItem, observed: CodexThreadItem): boolean {
  return (
    ['agentId', 'parentAgentId', 'providerParentRef', 'producerKind', 'attempt'] as const
  ).some((key) => observed[key] !== undefined && observed[key] !== saved[key])
}

/** Each constrain function fills the sparse item in place; false means it contradicts the saved row. */
function constrainMessage(
  item: CodexThreadItem,
  body: AgentJournalMessageItem,
  sessionId?: string
): boolean {
  if (item.type === 'userMessage') {
    return (
      !Object.hasOwn(item, 'content') ||
      // Rows saved before question replies were formatted still hold the raw payload.
      isDeepStrictEqual(
        formatCodexQuestionReplyBlocks(body.blocks),
        formatCodexQuestionReplyBlocks(codexMessageBlocks(item))
      )
    )
  }
  if (item.type === 'imageView') {
    const image = body.blocks.find((block) => block.type === 'image-ref')
    if (image?.type !== 'image-ref') {
      // The image could not be kept when it was viewed; its path may name another picture by now.
      delete item.path
    } else if (image.path !== undefined) {
      if (
        item.path !== undefined &&
        item.path !== image.path &&
        !matchesViewedImageSource(sessionId, image.path, item.path)
      ) {
        return false
      }
      item.path = image.path
    }
  }
  return true
}

function constrainToolInvocation(item: CodexThreadItem, body: AgentJournalToolCallItem): boolean {
  const fields = readRecord(body.input)
  for (const key of savedInputKeys(item.type)) {
    if (isRecorded(fields[key])) {
      if (Object.hasOwn(item, key) && !isDeepStrictEqual(item[key], fields[key])) {
        return false
      }
      item[key] = fields[key]
    }
  }
  if (
    (item.type === 'mcpToolCall' || item.type === 'dynamicToolCall') &&
    !(body.codexHelperSnapshot && body.input === undefined)
  ) {
    if (Object.hasOwn(item, 'arguments') && !isDeepStrictEqual(body.input, item.arguments)) {
      return false
    }
    item.arguments = body.input
  }
  if (item.type === 'mcpToolCall' && !constrainMcpIdentity(item, body.mcpIdentity)) {
    return false
  }
  if (item.type === 'dynamicToolCall' && !constrainDynamicToolIdentity(item, body.name)) {
    return false
  }
  if (item.type === 'fileChange' && item.changes === undefined && fields.changes !== undefined) {
    item.changes = fields.changes
  }
  return rebuildsSavedInvocation(item, body)
}

function savedInputKeys(type: string): string[] {
  switch (type) {
    case 'commandExecution':
      return ['command', 'cwd']
    case 'collabAgentToolCall':
      return ['prompt']
    default:
      return []
  }
}

function isRecorded(value: unknown): boolean {
  return value !== undefined && value !== null
}

function constrainMcpIdentity(
  item: CodexThreadItem,
  saved: AgentJournalToolCallItem['mcpIdentity']
): boolean {
  for (const key of ['server', 'tool'] as const) {
    const value = saved?.[key]
    if (value !== undefined) {
      if (item[key] !== undefined && item[key] !== value) {
        return false
      }
      item[key] = value
    }
  }
  return true
}

/** Whether translating the filled-in item again yields the call the saved row shows. */
function rebuildsSavedInvocation(item: CodexThreadItem, body: AgentJournalToolCallItem): boolean {
  const invocation = codexItemBody({
    ...historyInvocationFields(item),
    type: item.type,
    id: item.id
  })
  const rebuilt = invocation?.kind === 'tool-call' ? invocation : undefined
  if (
    body.mcpIdentity &&
    (rebuilt?.mcpIdentity?.server !== body.mcpIdentity.server ||
      rebuilt.mcpIdentity.tool !== body.mcpIdentity.tool)
  ) {
    return false
  }
  const fields = readRecord(body.input)
  const interpreted = readRecord(rebuilt ? rebuilt.input : null)
  return ['command', 'cwd', 'prompt'].every(
    (key) => !isRecorded(fields[key]) || isDeepStrictEqual(interpreted[key], fields[key])
  )
}

/** Restore sparse dynamicToolCall namespace/tool from saved name and reject conflicting identity. */
function constrainDynamicToolIdentity(item: CodexThreadItem, savedName: string): boolean {
  const slash = savedName.indexOf('/')
  const savedNamespace =
    slash > 0 && savedName.slice(0, slash) !== 'dynamic' ? savedName.slice(0, slash) : null
  const savedTool =
    slash !== -1 ? savedName.slice(slash + 1) : savedName === 'dynamic' ? null : savedName
  if (item.namespace === undefined && savedNamespace !== null) {
    item.namespace = savedNamespace
  }
  if (item.tool === undefined && savedTool !== null) {
    item.tool = savedTool
  }
  const projected = codexItemBody({
    ...historyInvocationFields(item),
    type: item.type,
    id: item.id
  })
  return (
    projected?.kind === 'tool-call' &&
    (projected.name === savedName ||
      // Pre-qualification legacy rows stored bare `tool` without `dynamic/`.
      (slash === -1 && projected.name === `dynamic/${savedName}`))
  )
}
