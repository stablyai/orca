import { createHash } from 'node:crypto'
import { setImmediate } from 'node:timers/promises'
import { runsGitPush } from '../../../github/pr-watch/git-push-update-lines'
import { isPullRequestCreateScript } from '../../../../shared/native-chat/tools/native-chat-opened-pull-requests'
import { nativeChatToolCallScript } from '../../../../shared/native-chat/tools/native-chat-tool-call-script'
import { CODEX_RESTORE_MAX_BYTES } from '../../structured/journal/codex-structured-journal-translation-restore'
import { sliceAtCodeUnitLimit } from '../../../../shared/text/surrogate-safe-text-slice'
import { isUtf8ByteLengthWithinLimit } from '../../../../shared/text/utf8-byte-limits'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { codexItemRunState } from '../../structured/items/codex-item-run-state'
import { toolExecutionMetadata } from '../../../../shared/native-chat/tools/native-chat-tool-identity'
import {
  attachCodexCappedOutputMeta,
  codexCommandOutput,
  codexDynamicToolOutput,
  codexReasoningText,
  qualifiedToolCallName,
  toolCallArguments,
  mcpToolOutput
} from '../../structured/items/codex-item-result-readers'
import { codexMessageBlocks } from '../../structured/items/codex-structured-item-translation'
import type { CodexThreadItem } from '../../structured/items/codex-thread-item-identity'
import {
  readReceiverThreadIds,
  readCodexCollabStates
} from '../../structured/items/codex-collab-agent-tool-call'
import { imagePath, generatedImageUrl } from '../../structured/items/codex-image-item-translation'
import { readRecord, readString, readTextContent } from '../../app-server/codex-item-field-readers'
import {
  capToolOutputPayload,
  capJournalToolOutputEdges,
  JOURNAL_TOOL_OUTPUT_CAP_BYTES
} from '../../../native-chat/agent-session-journal/journal-tool-output-cap'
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

/** Keep the save-time cut copy before a finished tool can overflow the import workspace. */
export function capHistoryToolOutput(
  item: CodexThreadItem,
  saved: AgentJournalRenderItem | null,
  check: () => void,
  previous?: CodexThreadItem
): Promise<CodexThreadItem> | null {
  if (item.type !== 'commandExecution' && item.type !== 'mcpToolCall') {
    return null
  }
  if (codexItemRunState(item) === 'running' && !item.error) {
    return null
  }
  const text = item.type === 'commandExecution' ? codexCommandOutput(item) : mcpToolOutput(item)
  if (text === null || isUtf8ByteLengthWithinLimit(text, JOURNAL_TOOL_OUTPUT_CAP_BYTES)) {
    return null
  }
  // Earlier releases could save an output whole. Never shorten it on reopen.
  const body = saved?.body
  if (
    body?.kind === 'tool-call' &&
    body.output &&
    !body.output.truncated &&
    (body.state !== 'running' || body.output.head === text)
  ) {
    return null
  }
  // The writer needs the middle of PR and push results. Anything already over the budget
  // in code units could never reach it whole, even with one byte per character.
  if (text.length < CODEX_RESTORE_MAX_BYTES) {
    const command = item.command ?? previous?.command
    const args = item.arguments ?? previous?.arguments
    const previousInput = body?.kind === 'tool-call' ? body.input : undefined
    const script =
      item.type === 'commandExecution'
        ? nativeChatToolCallScript('shell', command == null ? previousInput : { command })
        : nativeChatToolCallScript(
            qualifiedToolCallName(item, 'server', 'mcp'),
            args == null ? previousInput : toolCallArguments(args)
          )
    if (
      script &&
      (isPullRequestCreateScript(script) || (/push|\\\n/u.test(script) && runsGitPush(script)))
    ) {
      return null
    }
  }
  return cutHistoryToolOutput(item, text, check)
}

async function cutHistoryToolOutput(
  item: CodexThreadItem,
  text: string,
  check: () => void
): Promise<CodexThreadItem> {
  const hash = createHash('sha256')
  let byteLength = 0
  for (let offset = 0; offset < text.length;) {
    if (offset) {
      await setImmediate()
      check()
    }
    const part = sliceAtCodeUnitLimit(text.slice(offset), 256 * 1024)
    const bytes = Buffer.from(part, 'utf8')
    hash.update(bytes)
    byteLength += bytes.byteLength
    offset += part.length
  }
  // V8 slices can retain the whole reply. Copy just the edges, preserving UTF-16 code units.
  const cut = capJournalToolOutputEdges(text, text, byteLength)
  const head = Buffer.from(cut, 'utf16le').toString('utf16le')
  const payload =
    item.type === 'commandExecution'
      ? { aggregatedOutput: head }
      : item.error
        ? { error: { message: head } }
        : { result: { content: [{ type: 'text', text: head }] } }
  return {
    ...item,
    ...attachCodexCappedOutputMeta(payload, { head, byteLength, digest: hash.digest('hex') })
  }
}
