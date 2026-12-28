import type { AiVaultListResult, AiVaultSession } from '#shared/ai-vault/contracts/ai-vault-types'
import type { AgentJournalSnapshot } from '#shared/agent-session/journal/agent-session-journal-types'
import {
  type ConversationReferenceCreate,
  type ConversationReferenceRead,
  type ConversationReferenceRetarget,
  type ConversationReferencePage,
  type ConversationReference,
  type ConversationSource,
  parseConversationReferenceUri,
  conversationReferenceSnapshotCount
} from '#shared/conversation-reference'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { conversationProject } from './conversation-reference-page'
import {
  scopedConversationPage,
  type SourceMessage,
  type ReferenceScope,
  type SourcePage
} from './conversation-reference-scope'
import { journalItemsThrough } from '../native-chat/agent-session-journal-cut'
import { ensurePersistedStructuredAgentSessionHostUnlessRefused } from '../runtime/agent-session/installation/structured-agent-session-host-refusal'
import {
  historyRowOfDeletedChat,
  historyRowOwnershipLookup
} from './structured-sessions/history-row-ownership-lookup'
import { conversationReferenceRangeCut } from './conversation-reference-range'
import {
  saveConversationReference,
  loadConversationReference,
  loadConversationReferenceCut,
  type ConversationReferenceCut
} from './conversation-reference-store'
import { readConversationReferenceJournal } from './conversation-reference-journal'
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

type JournalConversationMessage = {
  id: string
  role: 'user' | 'assistant' | 'tool'
  text: string
  timestamp: number | null
}

/** A chat's sent messages as plain text, the way a reference or a fork reads them. */
export function* journalConversationMessages(
  snapshot: AgentJournalSnapshot
): Generator<JournalConversationMessage> {
  for (const message of projectStructuredAgentSessionMessages(
    snapshot.items,
    [],
    snapshot.submissions
  )) {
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
      yield { id: message.id, role: message.role, text, timestamp: message.timestamp }
    }
  }
}

function sourceMessages(snapshot: AgentJournalSnapshot): SourceMessage[] {
  const messages: SourceMessage[] = []
  const truncated = new Set(
    snapshot.items
      .filter(({ body }) =>
        body.kind === 'tool-call'
          ? body.output?.truncated
          : body.kind === 'diff' && body.patch.truncated
      )
      .map((item) => item.itemId)
  )
  for (const message of journalConversationMessages(snapshot)) {
    messages.push({
      id: message.id,
      role: message.role,
      text: message.text,
      timestamp: message.timestamp === null ? null : new Date(message.timestamp).toISOString(),
      ...(truncated.has(message.id) ? { textTruncated: true } : {})
    })
  }
  return messages
}

type Access = (sessionId: string) => void | Promise<void>
function structuredSource(source: Extract<ConversationSource, { kind: 'structured' }>) {
  const host = getStructuredAgentSessionHost()
  const record = host?.deps.store.getRecord(source.sessionId)
  if (!host || !record || record.location.workspaceId !== source.workspaceId) {
    throw new Error('The source chat is unavailable.')
  }
  return { host, record }
}

async function sourcePage(
  source: ConversationSource,
  agent: string,
  id: string,
  request: ConversationReferenceRead,
  scope: ReferenceScope,
  assertAccess?: Access,
  signal?: AbortSignal,
  ensureHost?: () => Promise<void>,
  range?: ConversationReferenceCreate['range']
): Promise<SourcePage & { cut?: ConversationReferenceCut }> {
  if (source.kind === 'transcript') {
    if (range) {
      throw new Error('Only an Orca chat can be referenced by a range of turns.')
    }
    await assertTranscriptAccess(source, assertAccess, ensureHost)
    if (!source.filePath) {
      throw new Error('The source file is unavailable.')
    }
    const roots = isWslUncPath(source.filePath) ? await localAiVaultScanRoots() : null
    const page = await readConversationTranscriptInService(
      {
        id,
        source,
        request,
        scope,
        ...(roots ? { wslOpenCodeReaders: roots.wslOpenCodeReaders } : {})
      },
      signal
    )
    await assertTranscriptAccess(source, assertAccess)
    return page
  }
  await assertAccess?.(source.sessionId)
  await ensureHost?.()
  const { host, record } = structuredSource(source)
  if (record.provider !== agent) {
    throw new Error('The source chat changed.')
  }
  const snapshot = await readConversationReferenceJournal(host, record.sessionId)
  const legacy = scope.legacy
  const kept = legacy ? journalItemsThrough(snapshot, legacy) : null
  if (
    legacy &&
    (!kept ||
      legacy.journalEpoch !== snapshot.cursor.epoch ||
      !kept.some(
        (item) => item.itemId === legacy.journalItemId && item.sequence === legacy.journalSequence
      ))
  ) {
    throw new Error('The source chat was rewound past this snapshot.')
  }
  const messages = sourceMessages(snapshot)
  if (legacy && messages[legacy.messageCount - 1]?.id !== legacy.journalItemId) {
    throw new Error('The referenced message changed.')
  }
  const tail = await host.history({ sessionId: record.sessionId, direction: 'tail', limit: 1 })
  if (
    !tail.ok ||
    tail.page.epoch !== snapshot.cursor.epoch ||
    (tail.page.liveCursor && tail.page.liveCursor.sequence !== snapshot.cursor.sequence)
  ) {
    throw new Error('The source changed while reading. Try again.')
  }
  const working = tail.page.working
  const lastAsk = working ? messages.findLastIndex((m) => m.role === 'user') : -1
  scope.settled = lastAsk >= 0 ? lastAsk : messages.length
  if (range) {
    const cut = conversationReferenceRangeCut(
      snapshot,
      (s) => [...journalConversationMessages(s)],
      range,
      working
    )
    scope.change = {
      follow: 'snapshot',
      selection: { kind: 'messages', first: cut.fromMessage, last: cut.messageCount - 1 }
    }
  } else if (!id) {
    scope.change = { follow: scope.settled ? 'snapshot' : 'live' }
  }
  const identity = JSON.stringify([
    record.sessionId,
    record.createdAt,
    record.provider,
    source.workspaceId,
    snapshot.cursor.epoch
  ])
  const result = scopedConversationPage(id, identity, messages, request, scope)
  const directory =
    record.launchDirectory ??
    (await host.deps.resolveWorkspacePath?.(source.workspaceId).catch(() => undefined))
  await assertAccess?.(source.sessionId)
  const current = structuredSource(source)
  if (
    current.host !== host ||
    current.record.createdAt !== record.createdAt ||
    current.record.provider !== agent
  ) {
    throw new Error('The source chat changed.')
  }
  signal?.throwIfAborted()
  const guard = result.guard
  if (guard?.follow !== 'snapshot') {
    return { ...result, ...conversationProject(directory) }
  }
  const last = messages[guard.through - 1]
  const item = snapshot.items.find((candidate) => candidate.itemId === last?.id)
  if (!item) {
    throw new Error('The source chat could not be pinned.')
  }
  return {
    ...result,
    ...conversationProject(directory),
    cut: {
      journalItemId: item.itemId,
      journalEpoch: snapshot.cursor.epoch,
      journalSequence: item.sequence,
      messageCount: guard.through,
      ...(guard.selection.kind === 'all' ? {} : { fromMessage: result.first })
    }
  }
}

export async function createLocalConversationReference(
  request: ConversationReferenceCreate,
  list: ListSessions,
  assertAccess?: Access,
  ensureHost?: () => Promise<void>
): Promise<ConversationReference> {
  let { source } = request
  let agent: string
  if (source.kind === 'structured') {
    await assertAccess?.(source.sessionId)
    await ensureHost?.()
    agent = structuredSource(source).record.provider
  } else {
    const session = await resolveTranscript(source, list)
    source = { ...source, filePath: session.filePath, codexHome: session.codexHome }
    agent = session.agent
  }
  const page = await sourcePage(
    source,
    agent,
    '',
    { reference: 'new', limit: 1 },
    { change: { follow: 'live' } },
    assertAccess,
    undefined,
    source.kind === 'transcript' ? ensureHost : undefined,
    request.range
  )
  if (!page.guard) {
    throw new Error('Could not verify the source conversation.')
  }
  return saveConversationReference({ ...request, source }, agent, page.cut, page.guard, page.first)
}

async function openReference(uri: string) {
  const identity = parseConversationReferenceUri(uri)
  if (!identity) {
    throw new Error('Invalid conversation reference.')
  }
  const stored = await loadConversationReference(identity.id)
  if (!stored) {
    return null
  }
  const legacy = stored.guard ? null : await loadConversationReferenceCut(identity.id)
  if (
    Boolean(stored.uri) !== Boolean(stored.guard) ||
    (stored.uri && stored.uri !== uri) ||
    (!stored.guard && !legacy && conversationReferenceSnapshotCount(uri) !== null)
  ) {
    throw new Error('The reference no longer matches its saved source.')
  }
  const scope: ReferenceScope = { guard: stored.guard, legacy: legacy ?? undefined }
  return { stored, scope, identity }
}

export async function retargetLocalConversationReference(
  request: ConversationReferenceRetarget,
  ensureHost?: () => Promise<void>,
  assertAccess?: Access
): Promise<ConversationReference | null> {
  const opened = await openReference(request.reference)
  if (!opened) {
    return null
  }
  const { stored, scope, identity } = opened
  if (request.selection && !request.version) {
    throw new Error('Refresh the source before choosing a range.')
  }
  const page = await sourcePage(
    stored.source,
    stored.agent,
    identity.id,
    { reference: request.reference, limit: 1 },
    { ...scope, change: request },
    assertAccess,
    undefined,
    ensureHost
  )
  if (!page.guard) {
    throw new Error('Could not verify the source conversation.')
  }
  return saveConversationReference(
    { source: stored.source, title: stored.title, executionHostId: identity.hostId },
    stored.agent,
    page.cut,
    page.guard,
    page.first
  )
}

export async function readLocalConversationReference(
  request: ConversationReferenceRead,
  signal?: AbortSignal,
  ensureHost?: () => Promise<void>,
  assertAccess?: Access
): Promise<ConversationReferencePage | null> {
  const opened = await openReference(request.reference)
  if (!opened) {
    return null
  }
  const { stored, scope, identity } = opened
  const page = await sourcePage(
    stored.source,
    stored.agent,
    identity.id,
    request,
    scope,
    assertAccess,
    signal,
    ensureHost
  )
  return {
    reference: { uri: request.reference, agent: stored.agent, title: stored.title },
    ...page
  }
}
