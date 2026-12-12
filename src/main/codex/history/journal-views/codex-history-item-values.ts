import { toolExecutionMetadata } from '../../../../shared/native-chat/tools/native-chat-tool-identity'
import {
  attachCodexCappedOutputMeta,
  codexCommandOutput,
  codexDynamicToolOutput,
  codexReasoningText,
  toolCallArguments,
  mcpToolOutput
} from '../../structured/items/codex-item-result-readers'
import { codexDelegatedPrompt } from '../../structured/items/codex-delegated-prompt'
import { codexMessageBlocks } from '../../structured/items/codex-structured-item-translation'
import type { CodexThreadItem } from '../../structured/items/codex-thread-item-identity'
import {
  readReceiverThreadIds,
  readCodexCollabStates
} from '../../structured/items/codex-collab-agent-tool-call'
import { imagePath, generatedImageUrl } from '../../structured/items/codex-image-item-translation'
import { readRecord, readString, readTextContent } from '../../app-server/codex-item-field-readers'
import { capToolOutputPayload } from '../../../native-chat/agent-session-journal/journal-tool-output-cap'
import { HISTORY_ASSOCIATION, HISTORY_ITEM_TIMINGS } from './codex-history-source-facts'

function copyKnown(
  source: Record<string, unknown>,
  keys: readonly string[]
): Record<string, unknown> {
  return Object.fromEntries(
    keys.filter((key) => source[key] != null).map((key) => [key, source[key]])
  )
}

/** Canonical spellings use the same semantic readers as the live pure projection. */
export function historySourceItem(item: CodexThreadItem): CodexThreadItem | null {
  if (
    (item.type === 'userMessage' || item.type === 'agentMessage') &&
    item.role !== undefined &&
    item.role !== (item.type === 'userMessage' ? 'user' : 'assistant')
  ) {
    return null
  }
  let payload: Record<string, unknown>
  switch (item.type) {
    case 'userMessage':
    case 'agentMessage': {
      payload = copyKnown(item, ['clientId', 'delivery', 'questions'])
      const blocks = codexMessageBlocks(item)
      if (
        blocks.length ||
        (item.type === 'userMessage' && (item.text !== undefined || item.content !== undefined))
      ) {
        payload.content = blocks.map((block) =>
          block.type === 'text'
            ? { type: 'text', text: block.text }
            : block.type === 'image-ref'
              ? block.path
                ? { type: 'localImage', path: block.path }
                : { type: 'image', url: block.url }
              : block
        )
      }
      break
    }
    case 'functionCallOutput':
      if (codexDelegatedPrompt(item) === null) {
        return null
      }
      payload = copyKnown(item, ['name', 'namespace', 'output'])
      break
    case 'plan': {
      const text = readTextContent(item, 'text')
      payload = text === null ? {} : { text }
      break
    }
    case 'reasoning': {
      const text = codexReasoningText(item)
      payload = text === null ? {} : { text }
      break
    }
    case 'commandExecution': {
      const output = codexCommandOutput(item)
      payload = {
        ...copyKnown(item, ['command', 'cwd', 'commandActions', 'source', 'processId']),
        ...toolExecutionMetadata(item),
        ...(output === null ? {} : { aggregatedOutput: output })
      }
      break
    }
    case 'mcpToolCall': {
      const output = mcpToolOutput(item)
      const error = readString(readRecord(item.error), 'message')
      payload = {
        ...copyKnown(item, ['server', 'tool']),
        ...(item.arguments !== undefined ? { arguments: toolCallArguments(item.arguments) } : {}),
        ...(output === null
          ? {}
          : error === null
            ? { result: { content: [{ type: 'text', text: output }] } }
            : { error: { message: output } })
      }
      break
    }
    case 'dynamicToolCall': {
      const text = codexDynamicToolOutput(item)
      const capped = text === null ? null : capToolOutputPayload(text)
      payload = {
        ...copyKnown(item, ['namespace', 'tool']),
        ...(item.arguments !== undefined ? { arguments: toolCallArguments(item.arguments) } : {}),
        ...toolExecutionMetadata(item),
        // Catch-up retains and stages the save-time cut copy, so one huge unsaved dynamic tool
        // result cannot blow the bounded import workspace or plan and skip the whole window.
        ...(capped === null ? {} : { contentItems: [{ type: 'inputText', text: capped.head }] })
      }
      if (capped?.truncated) {
        payload = attachCodexCappedOutputMeta(payload, {
          head: capped.head,
          byteLength: capped.byteLength,
          digest: capped.digest
        })
      }
      break
    }
    case 'fileChange':
      payload = copyKnown(item, ['changes'])
      break
    case 'webSearch': {
      const action = readRecord(item.action)
      payload = {
        ...copyKnown(item, ['action', 'results']),
        ...((typeof item.query === 'string' && item.query.length) ||
        typeof action.query === 'string'
          ? {
              query: typeof item.query === 'string' && item.query.length ? item.query : action.query
            }
          : {})
      }
      break
    }
    case 'imageView': {
      const path = imagePath(item, 'path')
      payload = path === null ? {} : { path }
      break
    }
    case 'imageGeneration': {
      const savedPath = imagePath(item, 'savedPath'),
        result = generatedImageUrl(item)
      payload = {
        ...(savedPath === null ? {} : { savedPath }),
        ...(result === null ? {} : { result }),
        ...(item.failure ? { failure: true } : {})
      }
      break
    }
    case 'collabAgentToolCall': {
      const receivers = readReceiverThreadIds(item)
      const states = readCodexCollabStates(item)
      payload = {
        ...copyKnown(item, ['tool', 'prompt', 'model', 'reasoningEffort']),
        ...(Array.isArray(item.receiverThreadIds) ? { receiverThreadIds: receivers } : {}),
        ...(item.agentsStates == null
          ? {}
          : {
              agentsStates: Object.fromEntries(
                states.map((state) => [
                  state.threadId,
                  {
                    ...(state.status === null ? {} : { status: state.status }),
                    ...(state.message === null ? {} : { message: state.message })
                  }
                ])
              )
            })
      }
      break
    }
    case 'subAgentActivity':
      payload = copyKnown(item, ['kind', 'agentThreadId', 'agentPath'])
      break
    case 'contextCompaction':
      payload = {}
      break
    default:
      return null
  }
  const times = Object.fromEntries(
    HISTORY_ITEM_TIMINGS.filter(
      (key) =>
        typeof item[key] === 'number' &&
        Number.isFinite(item[key]) &&
        (!key.startsWith('completed') || item[key] !== 0)
    ).map((key) => [key, item[key]])
  )
  return {
    type: item.type,
    id: item.id,
    ...copyKnown(item, [...HISTORY_ASSOCIATION, 'threadId', 'turnId', 'status']),
    ...times,
    ...payload
  }
}
