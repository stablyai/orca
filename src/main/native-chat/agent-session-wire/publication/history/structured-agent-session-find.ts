import { unrefTimer } from '../../../../../shared/timers/unref-timer'
import type { JournalSqlReads } from '../../../agent-session-journal/journal-sql-reads'
import type {
  NativeChatFindInput,
  NativeChatFindOutcome
} from '../../../../../shared/native-chat/find/native-chat-session-find'
import {
  JOURNAL_FIND_PAGE_SIZE,
  type JournalFindPage,
  type JournalFindPosition
} from '../../../agent-session-journal/journal-find-contract'
import type { AgentJournalCursor } from '../../../../../shared/agent-session/journal/agent-session-journal-identity'
import { withNativeChatFindAdmission } from '../../../transcript-find/native-chat-find-admission'
import { NativeChatFindIndex } from '../../../transcript-find/native-chat-find-index'

type Reads = Pick<JournalSqlReads, 'cursor' | 'findPage'> &
  Partial<Pick<JournalSqlReads, 'findCursor'>>
type FindSnapshot = {
  key: string
  revision: AgentJournalCursor
  floor: number
  index: NativeChatFindIndex
}
type FindQuery = Pick<Parameters<Reads['findPage']>[0], 'revision' | 'query'>

const completed = new Map<string, FindSnapshot>()
let expiration: ReturnType<typeof setTimeout> | undefined
const MAX_CACHED_SCANS = 16
const MAX_DOCUMENT_BYTES = 32 * 1024 * 1024
const MAX_DELTA_CATCHUP_PASSES = 3

function retainScan(snapshot: FindSnapshot): void {
  completed.delete(snapshot.key)
  completed.set(snapshot.key, snapshot)
  let retained = 0
  for (const kept of completed.values()) {
    retained += kept.index.retainedBytes
  }
  while (completed.size > MAX_CACHED_SCANS || retained > 48 * 1024 * 1024) {
    const oldest = completed.keys().next().value!
    retained -= completed.get(oldest)!.index.retainedBytes
    completed.delete(oldest)
  }
  clearTimeout(expiration)
  expiration = setTimeout(() => completed.clear(), 60_000)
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
      const startEntryId =
        input.start && input.start.sequence === undefined ? input.start.entryId : undefined
      const cursorRead = reads.findCursor
        ? await reads.findCursor(signal, startEntryId)
        : { cursor: await reads.cursor() }
      const revision = cursorRead.cursor
      const resolvedInput =
        input.start && input.start.sequence === undefined && cursorRead.entrySequence !== undefined
          ? { ...input, start: { ...input.start, sequence: cursorRead.entrySequence } }
          : input
      const key = JSON.stringify([sessionId, revision.epoch, input.query])
      const kept = completed.get(key)
      const query = { query: input.query, revision }
      const scan =
        (kept?.revision.sequence === revision.sequence
          ? kept
          : kept && (await updateSnapshot(reads, kept, query, signal))) ??
        (await readSnapshot(reads, key, query, signal))
      if (scan) {
        signal?.throwIfAborted()
        retainScan(scan)
        return scan.index.select(resolvedInput)
      }
    }
    return { error: 'superseded' }
  })
}

async function readSnapshot(
  reads: Reads,
  key: string,
  query: FindQuery,
  signal: AbortSignal | undefined
): Promise<FindSnapshot | undefined> {
  const documents: JournalFindPage['documents'] = []
  let afterOrdinal = -1
  let afterPosition: JournalFindPosition | undefined
  let firstFloor: number | undefined
  let bytes = 0
  for (;;) {
    signal?.throwIfAborted()
    const page = await reads.findPage(
      { ...query, afterOrdinal, ...(afterPosition ? { afterPosition } : {}) },
      signal
    )
    signal?.throwIfAborted()
    if (page.changed || (firstFloor !== undefined && page.floor !== firstFloor)) {
      return undefined
    }
    firstFloor ??= page.floor
    for (const row of page.documents) {
      bytes += 128 + 2 * row.entryId.length
      if (bytes > MAX_DOCUMENT_BYTES) {
        throw new Error('Chat find exceeds its read budget')
      }
      documents.push(row)
    }
    if (page.nextOrdinal === null) {
      signal?.throwIfAborted()
      return {
        key,
        revision: query.revision,
        floor: page.floor,
        index: new NativeChatFindIndex(documents)
      }
    }
    afterOrdinal = page.nextOrdinal
    afterPosition = page.nextPosition ?? undefined
  }
}

async function updateSnapshot(
  reads: Reads,
  snapshot: FindSnapshot,
  query: FindQuery,
  signal: AbortSignal | undefined
): Promise<FindSnapshot | undefined> {
  let current = snapshot
  let targetSequence = query.revision.sequence
  if (current.revision.sequence >= targetSequence) {
    return undefined
  }
  // Each pass freezes its event ceiling so concurrent writes never extend an in-flight pass.
  for (let pass = 0; pass < MAX_DELTA_CATCHUP_PASSES; pass++) {
    const passCeiling = targetSequence
    const passRevision: AgentJournalCursor = { epoch: query.revision.epoch, sequence: passCeiling }
    const passQuery: FindQuery = { query: query.query, revision: passRevision }
    let observedSequence = passCeiling
    let after = current.revision.sequence
    const changed = new Set<string>()
    while (after < passCeiling) {
      signal?.throwIfAborted()
      const page = await reads.findPage(
        { ...passQuery, afterOrdinal: -1, changes: { after, floor: current.floor } },
        signal
      )
      signal?.throwIfAborted()
      if (page.changed || page.rescan || !page.changedIds) {
        return undefined
      }
      if (page.sequence !== undefined && page.sequence > observedSequence) {
        observedSequence = page.sequence
      }
      for (const id of page.changedIds) {
        changed.add(id)
      }
      const nextAfter = page.nextChange ?? passCeiling
      if (nextAfter <= after) {
        return undefined
      }
      after = nextAfter
    }
    const updated = new Map<string, JournalFindPage['documents'][number]>()
    const distinctIds = [...changed]
    for (let offset = 0; offset < distinctIds.length; offset += JOURNAL_FIND_PAGE_SIZE) {
      const chunk = distinctIds.slice(offset, offset + JOURNAL_FIND_PAGE_SIZE)
      let afterOrdinal = -1
      for (;;) {
        signal?.throwIfAborted()
        const page = await reads.findPage({ ...passQuery, afterOrdinal, changedIds: chunk }, signal)
        signal?.throwIfAborted()
        if (page.changed || page.rescan || page.floor !== current.floor) {
          return undefined
        }
        if (page.sequence !== undefined && page.sequence > observedSequence) {
          observedSequence = page.sequence
        }
        for (const row of page.documents) {
          updated.set(row.entryId, row)
        }
        if (page.nextOrdinal === null) {
          break
        }
        afterOrdinal = page.nextOrdinal
      }
    }
    signal?.throwIfAborted()
    try {
      current.index.apply(changed, updated)
    } catch (error) {
      completed.delete(current.key)
      throw error
    }
    current = { ...current, revision: passRevision }
    if (observedSequence <= passCeiling) {
      return current
    }
    targetSequence = observedSequence
  }
  return current
}
