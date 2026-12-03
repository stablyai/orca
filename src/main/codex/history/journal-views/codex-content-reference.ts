import type { AgentJournalItemBody } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { readRecord } from '../../app-server/codex-item-field-readers'

/** The provider's persisted item address, independent of Orca's display and submission IDs. */
export type CodexContentReference = {
  threadId: string
  turnId: string
  itemId: string
  clientMessageId?: string
}

export function readCodexContentReference(value: unknown): CodexContentReference | undefined {
  const { threadId, turnId, itemId, clientMessageId } = readRecord(readRecord(value).codexContent)
  return typeof threadId === 'string' && typeof turnId === 'string' && typeof itemId === 'string'
    ? {
        threadId,
        turnId,
        itemId,
        ...(typeof clientMessageId === 'string' ? { clientMessageId } : {})
      }
    : undefined
}

export function withCodexContent(
  body: AgentJournalItemBody,
  reference: CodexContentReference
): AgentJournalItemBody {
  if (body.kind === 'message' || body.kind === 'tool-call' || body.kind === 'diff') {
    const referenced = { ...body, codexContent: reference }
    return referenced
  }
  return body
}

export function referencedCodexBody(body: AgentJournalItemBody): AgentJournalItemBody {
  if (!readCodexContentReference(body)) {
    return body
  }
  if (body.kind === 'message') {
    return { ...body, blocks: [] }
  }
  if (body.kind === 'tool-call') {
    return { ...body, input: null, output: undefined }
  }
  return body.kind === 'diff'
    ? { ...body, patch: { ...body.patch, head: '', truncated: true } }
    : body
}
