import { acceptsOutputChange, newHelperInvocation } from './codex-history-helper-import'
import { isDeepStrictEqual } from 'node:util'
import type {
  AgentJournalBoundedPayload,
  AgentJournalRenderItem
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  codexItemBody,
  codexMessageBlocks
} from '../../structured/items/codex-structured-item-translation'
import {
  codexCommandOutput,
  codexDynamicToolOutput,
  mcpToolOutput
} from '../../structured/items/codex-item-result-readers'
import {
  isCapCut,
  isWholeOfCutOutput
} from '../../../native-chat/agent-session-journal/journal-tool-output-cap'
import type { CodexThreadItem } from '../../structured/items/codex-thread-item-identity'
import { readRecord } from '../../app-server/codex-item-field-readers'
import { readCodexCollabStates } from '../../structured/items/codex-collab-agent-tool-call'
import {
  HISTORY_TOOL_CALL_TYPES,
  historyInvocationFields,
  STATUS_TRACKED_TOOL_TYPES
} from './codex-history-source-facts'

/** Saved presentation supplies only the constraints and sparse payload it actually retains. */
export function constrainSavedHistoryItem(
  saved: AgentJournalRenderItem | null,
  observed: CodexThreadItem,
  turnId?: string
): CodexThreadItem | null {
  const body = saved?.body
  if (!body) {
    return observed
  }
  if (
    body.kind === 'message' &&
    ((body.role === 'user' && observed.type !== 'userMessage') ||
      (body.role === 'reasoning' && observed.type !== 'reasoning') ||
      (body.role === 'assistant' &&
        !['agentMessage', 'imageView', 'imageGeneration'].includes(observed.type)))
  ) {
    return null
  }
  if (body.kind === 'tool-call' && !HISTORY_TOOL_CALL_TYPES.includes(observed.type)) {
    return null
  }
  if (body.kind === 'diff' && observed.type !== 'fileChange') {
    return null
  }
  for (const key of [
    'agentId',
    'parentAgentId',
    'providerParentRef',
    'producerKind',
    'attempt'
  ] as const) {
    if (observed[key] !== undefined && saved && observed[key] !== saved[key]) {
      return null
    }
  }
  const item = { ...observed }
  if (body.kind === 'message') {
    if (item.type === 'userMessage') {
      if (
        body.role !== 'user' ||
        (Object.hasOwn(item, 'content') &&
          !isDeepStrictEqual(body.blocks, codexMessageBlocks(item)))
      ) {
        return null
      }
    } else if (
      (item.type === 'agentMessage' && body.role !== 'assistant') ||
      (item.type === 'reasoning' && body.role !== 'reasoning')
    ) {
      return null
    }
    if (item.type === 'imageView') {
      const image = body.blocks.find((block) => block.type === 'image-ref')
      if (image?.type === 'image-ref' && image.path !== undefined) {
        if (item.path !== undefined && item.path !== image.path) {
          return null
        }
        item.path = image.path
      }
    }
  }
  if (body.kind === 'tool-call') {
    const fresh = newHelperInvocation(saved, item, turnId)
    if (fresh !== undefined) {
      return fresh
    }
    const fields = readRecord(body.input)
    const keys =
      item.type === 'commandExecution'
        ? ['command', 'cwd']
        : item.type === 'collabAgentToolCall'
          ? ['prompt']
          : []
    for (const key of keys) {
      if (fields[key] !== undefined && fields[key] !== null) {
        if (Object.hasOwn(item, key) && !isDeepStrictEqual(item[key], fields[key])) {
          return null
        }
        item[key] = fields[key]
      }
    }
    if (
      ['mcpToolCall', 'dynamicToolCall'].includes(item.type) &&
      !(body.codexHelperSnapshot && body.input === undefined)
    ) {
      if (Object.hasOwn(item, 'arguments') && !isDeepStrictEqual(body.input, item.arguments)) {
        return null
      }
      item.arguments = body.input
    }
    if (item.type === 'mcpToolCall') {
      for (const key of ['server', 'tool'] as const) {
        const value = body.mcpIdentity?.[key]
        if (value !== undefined && item[key] !== undefined && item[key] !== value) {
          return null
        }
        if (value !== undefined) {
          item[key] = value
        }
      }
    }
    if (item.type === 'dynamicToolCall' && !constrainDynamicToolIdentity(item, body.name)) {
      return null
    }
    if (item.type === 'fileChange' && item.changes === undefined && fields.changes !== undefined) {
      item.changes = fields.changes
    }
    const invocation = invocationBody(item)
    if (
      body.mcpIdentity &&
      (invocation?.kind !== 'tool-call' ||
        !isDeepStrictEqual(invocation.mcpIdentity, body.mcpIdentity))
    ) {
      return null
    }
    const interpreted = readRecord(invocation?.kind === 'tool-call' ? invocation.input : null)
    for (const key of ['command', 'cwd', 'prompt']) {
      if (
        fields[key] !== undefined &&
        fields[key] !== null &&
        !isDeepStrictEqual(interpreted[key], fields[key])
      ) {
        return null
      }
    }
    if (STATUS_TRACKED_TOOL_TYPES.includes(item.type)) {
      const helperCommand = saved?.agentId && item.type === 'commandExecution'
      const owner = helperCommand && body.codexHelperTurnId
      const outputText = helperCommand ? codexCommandOutput(item) : null
      if (owner && turnId && owner !== turnId) {
        if (body.output && outputText && isWholeOfCutOutput(outputText, body.output)) {
          item.aggregatedOutput = body.output.head
        }
        return item
      }
      const snapshot = helperCommand && body.codexHelperSnapshot
      const preview =
        snapshot ||
        (helperCommand &&
          (body.codexHelperPreview || (body.output?.truncated && !isCapCut(body.output))))
      const enriches =
        body.exitCode == null && item.exitCode != null && body.output?.head === outputText
      const provisional = snapshot || (preview && body.exitCode == null)
      const exit = enriches ? undefined : body.exitCode
      if (body.state !== 'running' && item.status === 'inProgress') {
        return null
      }
      if (
        body.state === 'completed' &&
        !provisional &&
        !enriches &&
        ['failed', 'interrupted', 'declined'].includes(String(item.status))
      ) {
        return null
      }
      if (
        body.state === 'failed' &&
        (!provisional || (snapshot && item.exitCode == null)) &&
        item.status === 'completed' &&
        item.error == null &&
        (item.exitCode == null || item.exitCode === 0)
      ) {
        return null
      }
      const known = !snapshot && exit !== undefined
      if (known && item.exitCode !== undefined && item.exitCode !== exit) {
        return null
      }
      const status = item.status ?? body.state
      const keepExit = !snapshot || (item.exitCode == null && status === body.state)
      if (keepExit && exit !== undefined && item.type === 'commandExecution') {
        item.exitCode = exit
      }
      if (
        (item.type === 'commandExecution' || item.type === 'dynamicToolCall') &&
        body.durationMs !== undefined &&
        item.durationMs === undefined
      ) {
        item.durationMs = body.durationMs
      }
      const output =
        item.type === 'commandExecution'
          ? codexCommandOutput(item)
          : item.type === 'mcpToolCall'
            ? mcpToolOutput(item)
            : item.type === 'dynamicToolCall'
              ? codexDynamicToolOutput(item)
              : null
      if (body.output?.truncated && output !== null && isWholeOfCutOutput(output, body.output)) {
        // Hold the saved cut copy, not the whole provider output, so catch-up memory stays bounded.
        if (item.type === 'commandExecution') {
          item.aggregatedOutput = body.output.head
        }
        if (item.type === 'mcpToolCall') {
          if (item.error == null) {
            item.result = { content: [{ type: 'text', text: body.output.head }] }
          } else {
            item.error = { ...readRecord(item.error), message: body.output.head }
          }
        }
        if (item.type === 'dynamicToolCall') {
          item.contentItems = [{ type: 'inputText', text: body.output.head }]
        }
      }
      if (item.type === 'collabAgentToolCall' && body.output?.truncated) {
        holdCutHelperMessage(item, body.output)
      }
      if (body.output && !body.output.truncated) {
        const changed = output !== null && output !== body.output.head
        if (changed && !acceptsOutputChange(body, output, !!preview)) {
          return null
        }
        if (!changed) {
          if (
            item.type === 'commandExecution' &&
            !(output === null && helperCommand && (preview || body.state === 'running'))
          ) {
            item.aggregatedOutput = body.output.head
          }
          if (item.type === 'mcpToolCall' && item.error == null) {
            item.result = { content: [{ type: 'text', text: body.output.head }] }
          }
          if (item.type === 'dynamicToolCall') {
            item.contentItems = [{ type: 'inputText', text: body.output.head }]
          }
        }
      }
    }
  }
  return item
}

/** Restore sparse dynamicToolCall namespace/tool from saved name and reject conflicting identity. */
function invocationBody(item: CodexThreadItem) {
  return codexItemBody({ ...historyInvocationFields(item), type: item.type, id: item.id })
}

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
  const projected = invocationBody(item)
  return (
    projected?.kind === 'tool-call' &&
    (projected.name === savedName ||
      // Pre-qualification legacy rows stored bare `tool` without `dynamic/`.
      (slash === -1 && projected.name === `dynamic/${savedName}`))
  )
}

/** A helper call whose one message ends the saved cut output holds that message's part of the cut copy. */
function holdCutHelperMessage(item: CodexThreadItem, saved: AgentJournalBoundedPayload): void {
  const reported = readCodexCollabStates(item).filter((state) => state.message)
  const message = reported.length === 1 ? reported[0].message : null
  const rebuilt = codexItemBody(item)
  const whole = rebuilt?.kind === 'tool-call' ? rebuilt.output?.head : undefined
  if (!message || whole === undefined || !whole.endsWith(message)) {
    return
  }
  const prefix = whole.slice(0, whole.length - message.length)
  if (!saved.head.startsWith(prefix) || !isWholeOfCutOutput(whole, saved)) {
    return
  }
  const snapshots = readRecord(item.agentsStates)
  const { threadId } = reported[0]
  item.agentsStates = {
    ...snapshots,
    [threadId]: { ...readRecord(snapshots[threadId]), message: saved.head.slice(prefix.length) }
  }
}
