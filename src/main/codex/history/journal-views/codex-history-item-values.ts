import { CODEX_RESTORE_MAX_BYTES } from '../../structured/journal/codex-structured-journal-translation-restore'
import { collectHistoryActions } from './codex-history-action-script'
import * as bounds from '../../../native-chat/agent-session-journal/item-lifecycle/journal-payload-bounds'
import { createHash } from 'node:crypto'
import { setImmediate } from 'node:timers/promises'
import { sliceAtCodeUnitLimit } from '../../../../shared/text/surrogate-safe-text-slice'
import { isUtf8ByteLengthWithinLimit } from '../../../../shared/text/utf8-byte-limits'
import type {
  AgentJournalBoundedPayload,
  AgentJournalRenderItem
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { codexItemRunState } from '../../structured/items/codex-item-run-state'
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
import {
  isCapCut,
  capJournalToolOutputEdges,
  JOURNAL_TOOL_OUTPUT_CAP_BYTES
} from '../../../native-chat/agent-session-journal/output/journal-tool-output-cap'
import {
  HISTORY_ASSOCIATION,
  HISTORY_ITEM_TIMINGS,
  historyToolOutputText,
  CODEX_OUTPUT_PREFIX
} from './codex-history-source-facts'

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
      payload = {
        ...copyKnown(item, ['namespace', 'tool']),
        ...(item.arguments !== undefined ? { arguments: toolCallArguments(item.arguments) } : {}),
        ...toolExecutionMetadata(item),
        ...(text === null ? {} : { contentItems: [{ type: 'inputText', text }] })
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
  { turnId, final }: { turnId: string; final: boolean },
  prior?: CodexThreadItem,
  latest?: unknown
): Promise<CodexThreadItem> | null {
  const text = historyToolOutputText(item)
  if (text === null || isUtf8ByteLengthWithinLimit(text, JOURNAL_TOOL_OUTPUT_CAP_BYTES)) {
    return null
  }
  const body = saved?.body?.kind === 'tool-call' ? saved.body : null
  const previous = body && body.state !== 'running' ? body.output : undefined
  const running =
    codexItemRunState(item) === 'running' &&
    (item.status != null || !body || body.state === 'running') &&
    !item.error &&
    (!prior || codexItemRunState(prior) === 'running') &&
    (!previous || (previous.truncated && !isCapCut(previous)))
  if (running && item.type !== 'dynamicToolCall' && !previous && !final) {
    return null
  }
  // Earlier releases could save an output whole. Never shorten it on reopen.
  if (
    body?.output &&
    !body.output.truncated &&
    ((body.state !== 'running' && !body.codexHelperSnapshot) || body.output.head === text)
  ) {
    return null
  }
  const defer = !!previous && isCapCut(previous) && !body?.codexHelperSnapshot
  const sameTurn = body?.codexHelperTurnId === turnId
  const minimum = !saved?.agentId ? Infinity : sameTurn ? (previous?.byteLength ?? 0) : 0
  const actions = collectHistoryActions(defer, minimum, item, prior, body?.input, latest)
  return cutHistoryToolOutput(item, text, check, previous, actions)
}

async function cutHistoryToolOutput(
  item: CodexThreadItem,
  text: string,
  check: () => void,
  previous: AgentJournalBoundedPayload | undefined,
  actions: ReturnType<typeof collectHistoryActions>
): Promise<CodexThreadItem> {
  const hash = createHash('sha256')
  const chunkSize = actions.current ? 64 * 1024 : 256 * 1024
  let prefix: string | undefined
  let byteLength = 0
  for (let offset = 0; offset < text.length;) {
    if (offset) {
      await setImmediate()
      check()
    }
    const part = sliceAtCodeUnitLimit(text.slice(offset), chunkSize)
    const size = Buffer.byteLength(part)
    if (previous && !prefix && byteLength + size > previous.byteLength) {
      const rest = bounds.utf8Head(part, previous.byteLength - byteLength)
      prefix = hash.copy().update(rest).digest('hex')
    }
    hash.update(part, 'utf8')
    byteLength += size
    offset += part.length
    actions.current?.write(part)
  }
  const digest = hash.digest('hex')
  const unchanged = previous?.byteLength === byteLength && previous.digest === digest
  const eligible = prefix === previous?.digest || byteLength >= actions.minimum
  const evidence =
    (await actions.finish(text, !unchanged && eligible, check)) ??
    (!previous && item.type !== 'commandExecution' && item.arguments === undefined
      ? { urls: null, updates: null }
      : undefined)
  // Keep the existing worker path when the complete push fits but its ref updates overflow.
  if (
    actions.current &&
    !unchanged &&
    item.type !== 'dynamicToolCall' &&
    evidence?.updates === null &&
    byteLength <= CODEX_RESTORE_MAX_BYTES
  ) {
    return prefix ? { ...item, [CODEX_OUTPUT_PREFIX]: prefix } : item
  }
  const payload = (head: string) =>
    item.type === 'commandExecution'
      ? { aggregatedOutput: head }
      : item.type === 'dynamicToolCall'
        ? { contentItems: [{ type: 'inputText', text: head }] }
        : item.error
          ? { error: { message: head } }
          : { result: { content: [{ type: 'text', text: head }] } }
  // V8 slices can retain the whole reply. Copy just the edges, preserving UTF-16 code units.
  const head =
    unchanged && isCapCut(previous)
      ? previous.head
      : Buffer.from(capJournalToolOutputEdges(text, text, byteLength), 'utf16le').toString(
          'utf16le'
        )
  return {
    ...item,
    ...(prefix ? { [CODEX_OUTPUT_PREFIX]: prefix } : {}),
    // Replace earlier evidence even when an unchanged result skipped the scan.
    prActionOutput: evidence,
    ...attachCodexCappedOutputMeta(payload(head), { head, byteLength, digest })
  }
}
