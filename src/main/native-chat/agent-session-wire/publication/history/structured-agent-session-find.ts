import { unrefTimer } from '../../../../../shared/timers/unref-timer'
import type { JournalSqlReads } from '../../../agent-session-journal/journal-sql-reads'
import {
  selectNativeChatFindMatch,
  type NativeChatFindInput,
  type NativeChatFindOutcome
} from '../../../../../shared/native-chat/find/native-chat-session-find'
import {
  agentJournalItemKey,
  parseAgentJournalItemKey
} from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { JournalFindPage } from '../../../agent-session-journal/journal-domain-find'
import { parseCodexFindAnchor } from '../../../../../shared/native-chat/find/codex-find-anchor'

import type { AgentJournalCursor } from '../../../../../shared/agent-session/journal/agent-session-journal-identity'
import { withNativeChatFindAdmission } from '../../../transcript-find/native-chat-find-admission'
import { resolveLegacyFindAnchor } from './structured-agent-session-find-legacy-anchor'

type Reads = Pick<JournalSqlReads, 'cursor' | 'findPage' | 'canonicalItemId' | 'historyOrigin'>
type FindSnapshot = {
  key: string
  revision: AgentJournalCursor
  floor: number
  bytes: number
  documents: JournalFindPage['documents']
}

let completed: FindSnapshot | undefined
let expiration: ReturnType<typeof setTimeout> | undefined
const MAX_DOCUMENT_BYTES = 32 * 1024 * 1024

function documentBytes({ entryId }: JournalFindPage['documents'][number]): number {
  return 128 + 2 * entryId.length
}

function retainScan(snapshot: FindSnapshot): void {
  completed = snapshot
  clearTimeout(expiration)
  expiration = setTimeout(() => {
    completed = undefined
  }, 60_000)
  unrefTimer(expiration)
}

export function findInStructuredAgentSession(
  reads: Reads,
  sessionId: string,
  input: NativeChatFindInput,
  signal?: AbortSignal
): Promise<NativeChatFindOutcome> {
  return withNativeChatFindAdmission(signal, async () => {
    for (let attempt = 0; attempt < 2; attempt++) {
      signal?.throwIfAborted()
      const revision = await reads.cursor()
      const key = JSON.stringify([sessionId, revision.epoch, input.query])
      const kept = completed?.key === key ? completed : undefined
      const query = { query: input.query, revision }
      let scan =
        kept?.revision.sequence === revision.sequence
          ? kept
          : kept && (await updateSnapshot(reads, kept, query, signal))
      if (!scan) {
        scan = await readSnapshot(reads, key, query, signal)
      }
      if (scan) {
        retainScan(scan)
        return selectStructuredMatch(reads, scan.documents, input, signal)
      }
    }
    return { error: 'superseded' }
  })
}

type FindQuery = Pick<Parameters<Reads['findPage']>[0], 'revision' | 'query'>

async function readSnapshot(
  reads: Reads,
  key: string,
  query: FindQuery,
  signal: AbortSignal | undefined
): Promise<FindSnapshot | undefined> {
  const documents: FindSnapshot['documents'] = []
  let afterOrdinal = -1
  let bytes = 0
  for (;;) {
    signal?.throwIfAborted()
    const page = await reads.findPage({ ...query, afterOrdinal })
    if (page.changed) {
      return undefined
    }
    for (const row of page.documents) {
      bytes += documentBytes(row)
      if (bytes > MAX_DOCUMENT_BYTES) {
        throw new Error('Chat find exceeds its read budget')
      }
      documents.push(row)
    }
    if (page.nextOrdinal === null) {
      documents.sort(compareFindDocuments)
      return { key, revision: query.revision, floor: page.floor, documents, bytes }
    }
    afterOrdinal = page.nextOrdinal
  }
}

function compareFindDocuments(
  left: FindSnapshot['documents'][number],
  right: FindSnapshot['documents'][number]
): number {
  return left.sequence - right.sequence || left.sequenceIndex - right.sequenceIndex
}

async function updateSnapshot(
  reads: Reads,
  snapshot: FindSnapshot,
  query: FindQuery,
  signal: AbortSignal | undefined
): Promise<FindSnapshot | undefined> {
  const changed = new Set<string>()
  const updated = new Map<string, FindSnapshot['documents'][number]>()
  let after = snapshot.revision.sequence
  if (after >= query.revision.sequence) {
    return undefined
  }
  while (after < query.revision.sequence) {
    signal?.throwIfAborted()
    const page = await reads.findPage({
      ...query,
      afterOrdinal: -1,
      changes: { after, floor: snapshot.floor }
    })
    if (page.changed || page.rescan || !page.changedIds) {
      return undefined
    }
    for (const id of page.changedIds) {
      changed.add(id)
    }
    for (const row of page.documents) {
      updated.set(row.entryId, row)
    }
    after = page.nextChange ?? query.revision.sequence
  }
  signal?.throwIfAborted()
  if (changed.size === 0) {
    return { ...snapshot, revision: query.revision }
  }
  let bytes = snapshot.bytes
  const edits = [...updated.values()].sort(compareFindDocuments)
  const documents: FindSnapshot['documents'] = []
  let next = 0
  for (const row of snapshot.documents) {
    if (changed.has(row.entryId)) {
      bytes -= documentBytes(row)
      continue
    }
    while (next < edits.length && compareFindDocuments(edits[next]!, row) < 0) {
      documents.push(edits[next++]!)
    }
    documents.push(row)
  }
  for (; next < edits.length; next++) {
    documents.push(edits[next]!)
  }
  for (const row of edits) {
    bytes += documentBytes(row)
  }
  if (bytes > MAX_DOCUMENT_BYTES) {
    throw new Error('Chat find exceeds its read budget')
  }
  return { ...snapshot, documents, bytes, revision: query.revision }
}

async function selectStructuredMatch(
  reads: Reads,
  documents: FindSnapshot['documents'],
  input: NativeChatFindInput,
  signal?: AbortSignal
): Promise<NativeChatFindOutcome> {
  const { messageAnchor, sourceSessionId } = input
  if (typeof messageAnchor === 'number' && sourceSessionId) {
    let key: string | undefined
    try {
      key = await resolveLegacyFindAnchor(reads, messageAnchor, sourceSessionId, signal)
    } catch {
      signal?.throwIfAborted()
    }
    const canonical = key ? await reads.canonicalItemId(key) : messageAnchor
    return selectNativeChatFindMatch(documents, { ...input, messageAnchor: canonical })
  }
  if (typeof messageAnchor !== 'string' || !sourceSessionId) {
    return selectNativeChatFindMatch(documents, input)
  }
  const codex = parseCodexFindAnchor(messageAnchor)
  const rawId = codex?.itemId ?? messageAnchor
  const keyForJournal =
    codex?.journalId ??
    agentJournalItemKey({
      provider: 'claude',
      sessionId: sourceSessionId,
      uuid: rawId
    })
  signal?.throwIfAborted()
  const canonical = await reads.canonicalItemId(keyForJournal)
  signal?.throwIfAborted()
  const legacy = documents.find(({ entryId }) => entryId === canonical)
  if (legacy) {
    return selectNativeChatFindMatch(documents, { ...input, messageAnchor: legacy.entryId })
  }
  const matches = documents.filter(({ entryId }) => {
    const identity = parseAgentJournalItemKey(entryId)
    return (
      (identity?.provider === 'claude' && identity.uuid === rawId) ||
      (identity?.provider === 'legacy' &&
        identity.sessionId === sourceSessionId &&
        (identity.recordId === rawId || identity.recordId === `${sourceSessionId}:${rawId}`))
    )
  })
  const match = matches.length === 1 ? matches[0] : undefined
  if (!match) {
    return selectNativeChatFindMatch(documents, { ...input, messageAnchor: rawId })
  }
  return selectNativeChatFindMatch(documents, { ...input, messageAnchor: match.entryId })
}
