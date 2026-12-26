import {
  isChatAttachmentStorePath,
  nativeChatAttachmentSpans
} from '../../../shared/native-chat/attachments/native-chat-text-attachment-references'
import {
  AGENT_SESSION_HISTORY_MAX_LIMIT,
  type AgentSessionHistoryRequest,
  type AgentSessionHistoryResult
} from '../../../shared/agent-session/agent-session-wire'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { isRootAgentJournalItem } from '../../../shared/agent-session/journal/agent-session-journal-producer'
import { isAgentSessionContextClear } from '../../../shared/agent-session/conversation-context/agent-session-context-clear'
import type {
  ChatExportBlock,
  ChatExportEntry,
  ChatExportPage,
  ChatExportRequest,
  ChatExportSnapshot
} from '../../../shared/agent-conversations/chat-export-contract'
import { AgentConversationRefusal } from './agent-conversation-refusal'
import { REMOTE_RPC_MAX_CONTENT_BYTES } from '../../../shared/remote-runtime/rpc/remote-rpc-content-budget'
import { measureJsonWithinByteLimit } from '../rpc/methods/session-tabs/session-tabs-mobile-sender-budget'

type ExportHistory = {
  history(
    request: AgentSessionHistoryRequest,
    scope: 'own-agent'
  ): Promise<AgentSessionHistoryResult>
  historyItem(sessionId: string, itemId: string): Promise<AgentJournalRenderItem | null>
}

export function chatExportChanged(): never {
  throw new AgentConversationRefusal(
    'chat_export_changed',
    'The chat changed during export. Wait for it to finish and export it again; no file was published.'
  )
}

function sameSnapshot(left: ChatExportSnapshot, right: ChatExportSnapshot): boolean {
  return (
    left.sessionId === right.sessionId &&
    left.head.epoch === right.head.epoch &&
    left.head.sequence === right.head.sequence
  )
}

/** Each page must belong to the same retained history; a changed head never becomes a partial export. */
export async function readChatExportPage(
  source: ExportHistory,
  sessionId: string,
  request: Omit<ChatExportRequest, 'id'>,
  maxBytes = REMOTE_RPC_MAX_CONTENT_BYTES - 64 * 1024
): Promise<Omit<ChatExportPage, 'metadata'>> {
  if (request.snapshot && request.snapshot.sessionId !== sessionId) {
    chatExportChanged()
  }
  const result = await source.history(
    {
      sessionId,
      direction: request.before ? 'before' : 'tail',
      ...(request.before ? { cursor: request.before } : {}),
      limit: request.checkOnly ? 1 : AGENT_SESSION_HISTORY_MAX_LIMIT
    },
    'own-agent'
  )
  if (!result.ok || result.page.sessionId !== sessionId) {
    chatExportChanged()
  }
  const page = result.page
  if (!page.liveCursor) {
    throw new AgentConversationRefusal(
      'incompatible_runtime',
      'This host cannot verify a complete chat export. Update Orca on that host.'
    )
  }
  const snapshot = { sessionId, head: page.liveCursor }
  if (request.snapshot && !sameSnapshot(request.snapshot, snapshot)) {
    chatExportChanged()
  }
  const baseBytes = measureJsonWithinByteLimit(
    { snapshot, entries: [], nextCursor: snapshot.head },
    maxBytes
  )
  if (baseBytes === null) {
    exportTooLarge()
  }
  if (request.checkOnly) {
    return { snapshot, entries: [], nextCursor: null }
  }
  const nextCursor = page.hasOlder ? page.window?.nextCursor : null
  if (page.hasOlder && !nextCursor) {
    chatExportChanged()
  }
  if (
    nextCursor &&
    (nextCursor.epoch !== snapshot.head.epoch ||
      nextCursor.sequence >= (request.before?.sequence ?? snapshot.head.sequence + 1))
  ) {
    chatExportChanged()
  }
  let remaining = maxBytes - baseBytes
  const groups: ChatExportEntry[][] = []
  let oldestSequence: number | undefined
  for (let end = page.items.length; end > 0;) {
    const sequence = page.items[end - 1].sequence
    let start = end - 1
    while (start > 0 && page.items[start - 1].sequence === sequence) {
      start--
    }
    const group: ChatExportEntry[] = []
    let groupBytes = 0
    for (let index = start; index < end; index++) {
      const entry = await completeEntry(source, sessionId, page.items[index])
      if (!entry) {
        continue
      }
      const bytes = measureJsonWithinByteLimit(entry, remaining - groupBytes - 1)
      if (bytes === null) {
        if (oldestSequence === undefined) {
          exportTooLarge()
        }
        return {
          snapshot,
          entries: groups.toReversed().flat(),
          nextCursor: { epoch: snapshot.head.epoch, sequence: oldestSequence }
        }
      }
      groupBytes += bytes + 1
      group.push(entry)
    }
    groups.push(group)
    remaining -= groupBytes
    oldestSequence = sequence
    end = start
  }
  return { snapshot, entries: groups.toReversed().flat(), nextCursor: nextCursor ?? null }
}

function exportTooLarge(): never {
  throw new AgentConversationRefusal(
    'chat_export_incomplete',
    'A saved item or history group exceeds this host’s complete export limit. No export file was published.'
  )
}

async function completeEntry(
  source: ExportHistory,
  sessionId: string,
  preview: AgentJournalRenderItem
): Promise<ChatExportEntry | null> {
  const tooLarge =
    preview.body.kind === 'status' && preview.body.presentation === 'history-item-too-large'
  if (!tooLarge && !isExportItem(preview)) {
    return null
  }
  let item = preview
  if (preview.shortened || tooLarge) {
    const full = await source.historyItem(sessionId, preview.itemId)
    if (
      !full ||
      full.itemId !== preview.itemId ||
      full.revision !== preview.revision ||
      full.sequence !== preview.sequence ||
      full.sequenceIndex !== preview.sequenceIndex
    ) {
      chatExportChanged()
    }
    if (full.shortened && isExportItem(full)) {
      exportTooLarge()
    }
    item = full
  }
  return exportEntry(item)
}

function isExportItem(item: AgentJournalRenderItem): boolean {
  const body = item.body
  return (
    isRootAgentJournalItem(item) &&
    (isAgentSessionContextClear(body) ||
      body.kind === 'tool-call' ||
      (body.kind === 'message' && (body.role === 'user' || body.role === 'assistant')))
  )
}

/** Replace attachment cards without changing literal prose, source references or code. */
function exportMessageText(text: string): string {
  const spans = nativeChatAttachmentSpans(text, isChatAttachmentStorePath)
  if (!spans.length) {
    return text
  }
  const parts: string[] = []
  let cursor = 0
  for (const span of spans) {
    parts.push(text.slice(cursor, span.start), '[File attachment; bytes not exported]')
    cursor = span.end
  }
  parts.push(text.slice(cursor))
  return parts.join('')
}

function exportEntry(item: AgentJournalRenderItem): ChatExportEntry | null {
  if (!isRootAgentJournalItem(item)) {
    return null
  }
  const { body } = item
  const identity = { itemId: item.itemId, observedAt: item.observedAt }
  if (isAgentSessionContextClear(body)) {
    return { ...identity, kind: 'clear' }
  }
  if (body.kind === 'tool-call') {
    return { ...identity, kind: 'tool', name: body.name }
  }
  if (body.kind !== 'message' || (body.role !== 'user' && body.role !== 'assistant')) {
    return null
  }
  const blocks: ChatExportBlock[] = body.blocks.flatMap((block): ChatExportBlock[] => {
    if (block.type === 'text') {
      return [{ kind: 'text', text: exportMessageText(block.text) }]
    }
    if (block.type === 'tool-call') {
      return [{ kind: 'tool', name: block.name }]
    }
    return block.type === 'image-ref' ? [{ kind: 'image' }] : []
  })
  return blocks.length ? { ...identity, kind: 'message', role: body.role, blocks } : null
}
