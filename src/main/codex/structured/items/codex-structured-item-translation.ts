import { formatNativeChatFileReference } from '#shared/native-chat/input/composer/agent-image-paste'
import {
  codexCommandOutput,
  codexDynamicToolOutput,
  codexReasoningText,
  qualifiedToolCallName,
  readCodexCappedOutputMeta,
  toolCallArguments,
  mcpToolOutput
} from './codex-item-result-readers'
import {
  toolExecutionMetadata,
  toolWebSearchResults
} from '#shared/native-chat/tools/native-chat-tool-identity'
import type { AgentJournalItemBody } from '#shared/agent-session/journal/agent-session-journal-types'
import type { NativeChatBlock } from '#shared/native-chat/native-chat-types'
import { CODEX_ASYNC_QUESTION_TOOL } from '#shared/native-chat/input/questions/codex-async-question-input'
import { formatCodexQuestionReplyBlocks } from '#shared/native-chat/transcript/codex-question-reply'
import { journalPayload } from '../../../native-chat/agent-session-journal/item-lifecycle/journal-payload-bounds'
import { unhandledProviderFrameJournalItem } from '../../../native-chat/agent-session-wire/providers/unhandled-provider-frame'
import { codexDelegatedPromptBody } from './codex-delegated-prompt'
import { codexImageItemBody } from './codex-image-item-translation'
import { commandActionFacts } from './codex-command-action-class'
import {
  codexCollabAgentToolCallBody,
  type CodexHelperName
} from './codex-collab-agent-item-translation'
import { codexItemRunState } from './codex-item-run-state'
import { codexFileChangePatch, codexFileChangesInPatchOrder } from './codex-file-change-patch'
import { readRecord, readString, readTextContent } from '../../app-server/codex-item-field-readers'
import type { CodexThreadItem } from './codex-thread-item-identity'
import { journalReasoningBody } from '../../../native-chat/agent-session-journal/item-lifecycle/journal-reasoning-row'

export function codexMessageBlocks(item: CodexThreadItem): NativeChatBlock[] {
  const text =
    item.type === 'agentMessage'
      ? (readString(item, 'text') ?? readTextContent(item, 'content'))
      : readString(item, 'text')
  if (text !== null) {
    return [{ type: 'text', text }]
  }
  const content = item.content
  if (!Array.isArray(content)) {
    return []
  }
  const blocks: NativeChatBlock[] = []
  for (const part of content) {
    if (typeof part !== 'object' || part === null) {
      continue
    }
    const record = part as Record<string, unknown>
    const partText = readString(record, 'text')
    if (partText !== null) {
      blocks.push({ type: 'text', text: partText })
    } else if (record.type === 'localAudio' && typeof record.path === 'string') {
      const audioPath = record.path
      blocks.push({ type: 'text', text: formatNativeChatFileReference(audioPath), audioPath })
    } else if (record.type === 'audio' || record.type === 'input_audio') {
      blocks.push({ type: 'text', text: '[Audio]' })
    } else if (record.type === 'image') {
      // Codex can name an image only by a file ID, which Orca cannot load; keep a bare marker.
      blocks.push(
        typeof record.url === 'string' && record.url.trim()
          ? { type: 'image-ref', url: record.url }
          : { type: 'image-ref' }
      )
    } else if (record.type === 'localImage' && typeof record.path === 'string') {
      blocks.push({ type: 'image-ref', path: record.path })
    }
  }
  return blocks
}

/** The message text displays the question; this call block enables replies. */
function codexAsyncQuestionBlock(item: CodexThreadItem): NativeChatBlock | null {
  if (item.type !== 'agentMessage' || item.delivery !== 'async' || !Array.isArray(item.questions)) {
    return null
  }
  return {
    type: 'tool-call',
    name: CODEX_ASYNC_QUESTION_TOOL,
    callId: item.id,
    input: { questions: item.questions }
  }
}

export type CodexJournalItem = {
  body: AgentJournalItemBody | null
  handled: boolean
}

function toolOutput(item: CodexThreadItem, text: string) {
  const capped = readCodexCappedOutputMeta(item, text)
  return capped ? { ...capped, truncated: true } : journalPayload(text)
}

function commandItem(item: CodexThreadItem): CodexJournalItem {
  const output = codexCommandOutput(item)
  const parsed = commandActionFacts(item)
  return {
    body: {
      kind: 'tool-call',
      name: parsed?.name ?? 'shell',
      callId: item.id,
      // Preserve raw execution details alongside the classified label.
      input: { command: item.command ?? null, cwd: item.cwd ?? null, ...parsed?.fields },
      state: codexItemRunState(item),
      ...toolExecutionMetadata(item),
      ...(output === null ? {} : { output: toolOutput(item, output) })
    },
    handled: true
  }
}

function fileChangeToolCall(item: CodexThreadItem, output?: string): CodexJournalItem {
  return {
    body: {
      kind: 'tool-call',
      name: 'apply_patch',
      callId: item.id,
      input: { changes: item.changes ?? null },
      state: codexItemRunState(item),
      ...(output === undefined ? {} : { output: journalPayload(output) })
    },
    handled: true
  }
}

function fileChangeItem(item: CodexThreadItem): CodexJournalItem {
  const recorded = Array.isArray(item.changes)
    ? item.changes.flatMap((change) => {
        const record = typeof change === 'object' && change !== null ? readRecord(change) : {}
        const path = readString(record, 'path')
        const diff = readString(record, 'diff')
        return path && diff ? [{ path, diff, kind: record.kind }] : []
      })
    : []
  const changes = codexFileChangesInPatchOrder(recorded)
  if (changes.length === 0 || codexItemRunState(item) !== 'completed') {
    return fileChangeToolCall(item)
  }
  const patch = codexFileChangePatch(changes)
  return {
    body: {
      kind: 'diff',
      path: changes.length === 1 ? changes[0]!.path : `${changes.length} files`,
      ...(changes.length > 1 ? { paths: changes.map((change) => change.path) } : {}),
      patch: journalPayload(patch)
    },
    handled: true
  }
}

/** Labels read top-level keys; wrap non-object arguments and omit empty objects. */
function mcpToolCallItem(item: CodexThreadItem): CodexJournalItem {
  const server = readString(item, 'server')
  const tool = readString(item, 'tool')
  const failure = readString(readRecord(item.error), 'message')
  const text = mcpToolOutput(item)
  return {
    body: {
      kind: 'tool-call',
      name: qualifiedToolCallName(item, 'server', 'mcp'),
      callId: item.id,
      ...(server && tool ? { mcpIdentity: { server, tool } } : {}),
      input: toolCallArguments(item.arguments),
      state: failure === null ? codexItemRunState(item) : 'failed',
      ...(text === null ? {} : { output: toolOutput(item, text) })
    },
    handled: true
  }
}

function dynamicToolCallItem(item: CodexThreadItem): CodexJournalItem {
  const text = codexDynamicToolOutput(item)
  return {
    body: {
      kind: 'tool-call',
      name: qualifiedToolCallName(item, 'namespace', 'dynamic', 'dynamic'),
      callId: item.id,
      input: toolCallArguments(item.arguments),
      state: codexItemRunState(item),
      ...toolExecutionMetadata(item),
      ...(text === null ? {} : { output: toolOutput(item, text) })
    },
    handled: true
  }
}

/** Hoist action fields for labels; description is the lowest-priority fallback. */
function webSearchInput(item: CodexThreadItem): Record<string, unknown> | null {
  const action = readRecord(item.action)
  const fields: [string, unknown][] = [
    ['url', readString(action, 'url')],
    ['pattern', readString(action, 'pattern')],
    ['description', readString(action, 'type')],
    ['action', item.action ?? null]
  ]
  const query = readString(item, 'query') ?? readString(action, 'query')
  const present = fields.filter(([, value]) => value !== null)
  // A blank query prevents the run header from falling back to raw JSON.
  return query === null && present.length === 0
    ? null
    : { query: query ?? '', ...Object.fromEntries(present) }
}

/** Web search has no status; action presence signals completion even when query is empty. */
function webSearchItem(item: CodexThreadItem): CodexJournalItem {
  const results = toolWebSearchResults(item.results)
  const hits = Array.isArray(item.results) && item.results.length > 0 ? item.results : null
  return {
    body: {
      kind: 'tool-call',
      name: 'web_search',
      callId: item.id,
      ...(results.length > 0 ? { webSearchResults: results } : {}),
      input: webSearchInput(item),
      state: item.action === null || item.action === undefined ? 'running' : 'completed',
      ...(hits === null ? {} : { output: journalPayload(JSON.stringify(hits)) })
    },
    handled: true
  }
}

/** Unknown items get bounded status rows; started supplies the earlier revision of a finished item. */
export function codexJournalItem(
  item: CodexThreadItem,
  helperName?: CodexHelperName,
  started?: CodexThreadItem
): CodexJournalItem {
  if (item.type === 'userMessage' || item.type === 'agentMessage') {
    const question = codexAsyncQuestionBlock(item)
    const messageBlocks =
      item.type === 'userMessage'
        ? formatCodexQuestionReplyBlocks(codexMessageBlocks(item))
        : codexMessageBlocks(item)
    const blocks = question ? [...messageBlocks, question] : messageBlocks
    return {
      body:
        blocks.length === 0
          ? null
          : { kind: 'message', role: item.type === 'userMessage' ? 'user' : 'assistant', blocks },
      handled: true
    }
  }
  const delegatedPrompt = codexDelegatedPromptBody(item)
  if (delegatedPrompt) {
    return { body: delegatedPrompt, handled: true }
  }
  if (item.type === 'commandExecution') {
    return commandItem(item)
  }
  if (item.type === 'fileChange') {
    return fileChangeItem(item)
  }
  if (item.type === 'mcpToolCall') {
    return mcpToolCallItem(item)
  }
  if (item.type === 'dynamicToolCall') {
    return dynamicToolCallItem(item)
  }
  if (item.type === 'webSearch') {
    return webSearchItem(item)
  }
  if (item.type === 'imageView' || item.type === 'imageGeneration') {
    return { body: codexImageItemBody(item), handled: true }
  }
  const collab = codexCollabAgentToolCallBody(item, helperName, started)
  if (collab) {
    return { body: collab, handled: true }
  }
  if (item.type === 'plan') {
    const text = readTextContent(item, 'text')
    return {
      body:
        text === null
          ? null
          : {
              kind: 'status',
              text,
              presentation: 'plan-document'
            },
      handled: true
    }
  }
  if (item.type === 'reasoning') {
    const text = codexReasoningText(item)
    return { body: journalReasoningBody(text), handled: true }
  }
  const unhandled = unhandledProviderFrameJournalItem('codex', `item:${item.type}`, item)
  return unhandled ? { body: unhandled.body, handled: false } : { body: null, handled: true }
}

export function codexItemBody(item: CodexThreadItem): AgentJournalItemBody | null {
  return codexJournalItem(item).body
}

function codexStreamingMessageBody(text: string): AgentJournalItemBody {
  return {
    kind: 'message',
    role: 'assistant',
    blocks: [{ type: 'text', text }]
  }
}

export function codexStreamingJournalItem(item: CodexThreadItem, text: string): CodexJournalItem {
  if (item.type === 'agentMessage') {
    return { body: codexStreamingMessageBody(text), handled: true }
  }
  if (item.type === 'reasoning') {
    return { body: journalReasoningBody(text), handled: true }
  }
  if (item.type === 'commandExecution') {
    return commandItem({ ...item, aggregatedOutput: text })
  }
  if (item.type === 'fileChange') {
    return fileChangeToolCall(item, text)
  }
  if (item.type === 'plan') {
    return {
      body: {
        kind: 'status',
        text,
        presentation: 'plan-document'
      },
      handled: true
    }
  }
  return {
    body: { kind: 'status', text },
    handled: true
  }
}
