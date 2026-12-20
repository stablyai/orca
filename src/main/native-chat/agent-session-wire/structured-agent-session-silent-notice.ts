// Shared idempotent writer for display-only silent chat notices: writes directly to the journal
// without creating a submission, starting a model turn, invoking hooks, or entering model context.

import { agentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { runKeyedSerializedOperation } from '../../../shared/concurrency/keyed-serialized-operations'
import {
  normalizeSilentChatNoticeLabel,
  SILENT_CHAT_NOTICE_ID_MAX_CHARS,
  SILENT_CHAT_NOTICE_MAX_CHARS,
  silentChatNoticeBody,
  silentChatNoticeClientMessageId,
  silentChatNoticeOf,
  silentChatNoticeSamePayload,
  type SilentChatNotice,
  type SilentChatNoticeRole
} from '../../../shared/native-chat/transcript/notices/silent-chat-notice'
import type { StructuredAgentSessionHost } from './host/structured-agent-session-host'
import { structuredAgentSessionConversationFence } from './host/structured-agent-session-provider-child'

export class SilentNoticeIdempotencyConflictError extends Error {
  readonly code = 'idempotency_conflict'

  constructor(id: string) {
    super(`Notice id "${id}" was already used with different content.`)
    this.name = 'SilentNoticeIdempotencyConflictError'
  }
}

export type WriteSilentChatNoticeInput = {
  id: string
  role: SilentChatNoticeRole
  text: string
  label?: string
}

export type WriteSilentChatNoticeResult = {
  sessionId: string
  id: string
  itemId: string
  role: SilentChatNoticeRole
  deduped: boolean
  notice: SilentChatNotice
}

const noticeWriteQueues = new Map<string, Promise<void>>()

export function validateSilentChatNoticeInput(input: WriteSilentChatNoticeInput): {
  id: string
  role: SilentChatNoticeRole
  markdown: string
  label?: string
} {
  const id = input.id.trim()
  if (!id || id.length > SILENT_CHAT_NOTICE_ID_MAX_CHARS) {
    throw new Error(
      `Notice id must be between 1 and ${SILENT_CHAT_NOTICE_ID_MAX_CHARS} characters.`
    )
  }
  const markdown = input.text.trim()
  if (!markdown) {
    throw new Error('Notice text cannot be empty.')
  }
  if (markdown.length > SILENT_CHAT_NOTICE_MAX_CHARS) {
    throw new Error(`Notice text cannot exceed ${SILENT_CHAT_NOTICE_MAX_CHARS} characters.`)
  }
  const label = normalizeSilentChatNoticeLabel(input.label)
  return {
    id,
    role: input.role,
    markdown,
    ...(label ? { label } : {})
  }
}

/** Appends a visible Markdown notice to `sessionId` idempotently without starting a turn. */
export function writeStructuredAgentSessionSilentNotice(
  host: Pick<StructuredAgentSessionHost, 'deps' | 'conversation'>,
  sessionId: string,
  input: WriteSilentChatNoticeInput
): Promise<WriteSilentChatNoticeResult> {
  const normalized = validateSilentChatNoticeInput(input)
  const queueKey = `${sessionId}:${normalized.id}`
  return runKeyedSerializedOperation(noticeWriteQueues, queueKey, async () => {
    const { journal } = await host.conversation(sessionId)
    const clientMessageId = silentChatNoticeClientMessageId(normalized.id)
    const identity = { provider: 'orca' as const, clientMessageId }
    const itemId = agentJournalItemKey(identity)
    const existingBody = await journal.reads.itemBody(itemId)
    if (existingBody) {
      const existing = silentChatNoticeOf(existingBody)
      if (existing && silentChatNoticeSamePayload(existing, normalized)) {
        return {
          sessionId,
          id: existing.id,
          itemId,
          role: existing.role,
          deduped: true,
          notice: existing
        }
      }
      throw new SilentNoticeIdempotencyConflictError(normalized.id)
    }
    const notice: SilentChatNotice = {
      id: normalized.id,
      role: normalized.role,
      markdown: normalized.markdown,
      ...(normalized.label ? { label: normalized.label } : {}),
      at: Date.now()
    }
    await journal.appendItem(identity, silentChatNoticeBody(notice), {
      fence: structuredAgentSessionConversationFence(host.deps.store, sessionId),
      turnScope: AGENT_JOURNAL_THREAD_SCOPE
    })
    return {
      sessionId,
      id: notice.id,
      itemId,
      role: notice.role,
      deduped: false,
      notice
    }
  })
}
