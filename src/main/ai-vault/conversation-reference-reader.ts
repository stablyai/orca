import type { AiVaultListResult, AiVaultSession } from '#shared/ai-vault/contracts/ai-vault-types'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionJournalReads } from '../native-chat/agent-session-journal/journal-reads'
import type {
  ConversationReferenceCreate,
  ConversationReferenceRead,
  ConversationReferencePage,
  ConversationReference,
  ConversationSource
} from '#shared/conversation-reference'
import { parseConversationReferenceUri } from '#shared/conversation-reference'
import { ensurePersistedStructuredAgentSessionHostUnlessRefused } from '../runtime/agent-session/installation/structured-agent-session-host-refusal'
import {
  historyRowOfDeletedChat,
  historyRowOwnershipLookup
} from './structured-sessions/history-row-ownership-lookup'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  collectConversationReferencePage,
  conversationProject
} from './conversation-reference-page'
import {
  saveConversationReference,
  loadConversationReference
} from './conversation-reference-store'
import { readConversationTranscriptInService } from './scan-service/session-scanner-service-spawn'
import { localAiVaultScanRoots } from './discovery/ai-vault-scan-roots'
import { isWslUncPath } from '#shared/file-access/wsl-paths'
import { projectStructuredAgentSessionMessages } from '#shared/agent-session/view/structured-agent-session-message-projection'

type ListSessions = () => Promise<AiVaultListResult>

async function resolveTranscript(
  source: Extract<ConversationSource, { kind: 'transcript' }>,
  list: ListSessions
): Promise<AiVaultSession> {
  const result = await list()
  const matches = result.sessions.filter(
    (session) =>
      session.agent === source.agent &&
      session.sessionId === source.sessionId &&
      (!source.filePath || session.filePath === source.filePath) &&
      (source.codexHome === undefined || session.codexHome === source.codexHome)
  )
  if (matches.length !== 1) {
    throw new Error(
      matches.length > 1
        ? 'More than one saved conversation matches this reference. Drag the intended history entry again.'
        : 'The source conversation is unavailable. Refresh Session History and attach it again.'
    )
  }
  return matches[0]!
}

async function assertTranscriptAccess(
  source: Pick<AiVaultSession, 'agent' | 'sessionId'> & { filePath?: string },
  assertAccess?: (sessionId: string) => void | Promise<void>,
  ensureHost?: () => Promise<void>
): Promise<void> {
  await assertAccess?.(source.sessionId)
  if (!getStructuredAgentSessionHost() && ensureHost) {
    await ensurePersistedStructuredAgentSessionHostUnlessRefused(ensureHost)
  }
  if (historyRowOfDeletedChat()?.(source)) {
    throw new Error('The source conversation is unavailable.')
  }
  // A provider's transcript ID can differ from the group member's Orca session ID.
  const owner = historyRowOwnershipLookup()?.(source)
  if (owner) {
    await assertAccess?.(owner.sessionId)
  }
}

export async function createLocalConversationReference(
  request: ConversationReferenceCreate,
  list: ListSessions,
  assertStructuredSessionAccess?: (sessionId: string) => void | Promise<void>,
  ensureHost?: () => Promise<void>
): Promise<ConversationReference> {
  const source = request.source
  if (source.kind === 'structured') {
    await assertStructuredSessionAccess?.(source.sessionId)
    const record = getStructuredAgentSessionHost()?.deps.store.getRecord(source.sessionId)
    if (!record || record.location.workspaceId !== source.workspaceId) {
      throw new Error('The source chat is unavailable.')
    }
    return saveConversationReference(request, record.provider)
  }
  const session = await resolveTranscript(source, list)
  await assertTranscriptAccess(session, assertStructuredSessionAccess, ensureHost)
  return saveConversationReference(
    {
      ...request,
      source: { ...source, filePath: session.filePath, codexHome: session.codexHome }
    },
    session.agent
  )
}

const SUBMISSION_LOOKUP_BATCH = 128

async function loadJournalSubmissions(
  reads: Pick<AgentSessionJournalReads, 'input'>,
  items: readonly AgentJournalRenderItem[],
  signal?: AbortSignal
): Promise<AgentJournalSubmission[]> {
  if (typeof reads.input !== 'function') {
    return []
  }
  const userItemIds = items
    .filter((item) => item.body.kind === 'message' && item.body.role === 'user')
    .map((item) => item.itemId)
  if (userItemIds.length === 0) {
    return []
  }
  const submissions: AgentJournalSubmission[] = []
  const seen = new Set<string>()
  for (let offset = 0; offset < userItemIds.length; offset += SUBMISSION_LOOKUP_BATCH) {
    signal?.throwIfAborted()
    const batch = userItemIds.slice(offset, offset + SUBMISSION_LOOKUP_BATCH)
    const answer = await reads.input({
      kind: 'batch',
      reads: batch.map((itemId) => ({ kind: 'input-for-item', itemId }))
    })
    for (const entry of answer.results) {
      if (
        entry.kind === 'input-for-item' &&
        entry.submission &&
        !seen.has(entry.submission.clientMessageId)
      ) {
        seen.add(entry.submission.clientMessageId)
        submissions.push(entry.submission)
      }
    }
  }
  return submissions
}

function feedJournalItems(
  items: readonly AgentJournalRenderItem[],
  submissions: readonly AgentJournalSubmission[],
  page: ReturnType<typeof collectConversationReferencePage>
): void {
  const truncatedIds = new Set<string>()
  for (const item of items) {
    const { body } = item
    if (
      (body.kind === 'tool-call' && body.output?.truncated) ||
      (body.kind === 'diff' && body.patch.truncated)
    ) {
      truncatedIds.add(item.itemId)
    }
  }
  for (const message of projectStructuredAgentSessionMessages(items, [], submissions)) {
    if (
      message.unsent ||
      message.queued ||
      (message.role !== 'user' && message.role !== 'assistant' && message.role !== 'tool')
    ) {
      continue
    }
    const text = message.blocks
      .flatMap((block) => {
        if (block.type === 'text') {
          return [block.text]
        }
        if (block.type === 'tool-call') {
          return [`${block.name}\n${JSON.stringify(block.input) ?? ''}`]
        }
        if (block.type === 'tool-result') {
          return [block.output]
        }
        if (block.type === 'image-ref') {
          return [`[Image: ${block.path ?? block.url ?? block.alt ?? ''}]`]
        }
        return []
      })
      .join('\n')
    if (text) {
      page.push({
        role: message.role,
        text,
        timestamp: message.timestamp === null ? null : new Date(message.timestamp).toISOString(),
        ...(truncatedIds.has(message.id) ? { textTruncated: true } : {})
      })
      if (page.done()) {
        break
      }
    }
  }
}

export async function readLocalConversationReference(
  request: ConversationReferenceRead,
  signal?: AbortSignal,
  ensureHost?: () => Promise<void>,
  assertStructuredSessionAccess?: (sessionId: string) => void | Promise<void>
): Promise<ConversationReferencePage | null> {
  const identity = parseConversationReferenceUri(request.reference)
  if (!identity) {
    throw new Error('Invalid conversation reference.')
  }
  const stored = await loadConversationReference(identity.id)
  if (!stored) {
    return null
  }
  const reference = { uri: request.reference, title: stored.title, agent: stored.agent }
  if (stored.source.kind === 'structured') {
    await assertStructuredSessionAccess?.(stored.source.sessionId)
    await ensureHost?.()
    await assertStructuredSessionAccess?.(stored.source.sessionId)
    const host = getStructuredAgentSessionHost()
    const record = host?.deps.store.getRecord(stored.source.sessionId)
    if (!host || !record || record.location.workspaceId !== stored.source.workspaceId) {
      throw new Error('The source chat is unavailable.')
    }
    const reads = await host.journalReads(record.sessionId)
    const cursor = await reads.cursor()
    const version = `${cursor.epoch}:${cursor.sequence}`
    const page = collectConversationReferencePage(identity.id, version, request)
    const items: AgentJournalRenderItem[] = []
    await reads.visitItems(
      { kinds: ['message', 'tool-call', 'diff'], signal },
      (_id, _sequence, _body, _attribution, item) => {
        items.push(item)
      }
    )
    const submissions = await loadJournalSubmissions(reads, items, signal)
    feedJournalItems(items, submissions, page)
    const directory =
      record.launchDirectory ??
      (await host.deps.resolveWorkspacePath?.(record.location.workspaceId).catch(() => undefined))
    const after = await reads.cursor()
    if (cursor.epoch !== after.epoch || cursor.sequence !== after.sequence) {
      throw new Error('The conversation changed while reading it. Retry without --cursor.')
    }
    await assertStructuredSessionAccess?.(record.sessionId)
    if (
      host.deps.store.getRecord(record.sessionId)?.location.workspaceId !==
      stored.source.workspaceId
    ) {
      throw new Error('The source chat is unavailable.')
    }
    return { reference, ...conversationProject(directory), ...page.finish() }
  }
  const source = stored.source
  await assertTranscriptAccess(source, assertStructuredSessionAccess, ensureHost)
  if (!source.filePath) {
    throw new Error('The reference has no saved source location. Attach it again.')
  }
  const roots = isWslUncPath(source.filePath) ? await localAiVaultScanRoots() : null
  const page = await readConversationTranscriptInService(
    {
      id: identity.id,
      source,
      request,
      ...(roots ? { wslOpenCodeReaders: roots.wslOpenCodeReaders } : {})
    },
    signal
  )
  await assertTranscriptAccess(source, assertStructuredSessionAccess)
  return { ...page, reference }
}
