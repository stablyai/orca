import { unrefTimer } from '../../../../../shared/timers/unref-timer'
import type { JournalSqlReads } from '../../../agent-session-journal/journal-sql-reads'
import type {
  NativeChatFindInput,
  NativeChatFindOutcome
} from '../../../../../shared/native-chat/find/native-chat-session-find'
import {
  JOURNAL_FIND_PAGE_SIZE,
  type JournalFindPage
} from '../../../agent-session-journal/journal-domain-find'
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

const completed = new Map<string, FindSnapshot>()
let expiration: ReturnType<typeof setTimeout> | undefined
const MAX_DOCUMENT_BYTES = 32 * 1024 * 1024

function documentBytes({ entryId }: JournalFindPage['documents'][number]): number {
  return 128 + 2 * entryId.length
}

function retainScan(snapshot: FindSnapshot): void {
  completed.delete(snapshot.key)
  completed.set(snapshot.key, snapshot)
  let retained = 0
  for (const kept of completed.values()) {
    retained += kept.index.retainedBytes
  }
  while (completed.size > 3 || retained > 48 * 1024 * 1024) {
    const oldest = completed.keys().next().value!
    retained -= completed.get(oldest)!.index.retainedBytes
    completed.delete(oldest)
  }
  clearTimeout(expiration)
  expiration = setTimeout(() => {
    completed.clear()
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
      const revision = await (reads.findCursor ? reads.findCursor(signal) : reads.cursor())
      const key = JSON.stringify([sessionId, revision.epoch, input.query])
      const kept = completed.get(key)
      const query = { query: input.query, revision }
      let scan =
        kept?.revision.sequence === revision.sequence
          ? kept
          : kept && (await updateSnapshot(reads, kept, query, signal))
      if (!scan) {
        scan = await readSnapshot(reads, key, query, signal)
      }
      if (scan) {
        signal?.throwIfAborted()
        retainScan(scan)
        return scan.index.select(input)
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
  const documents: JournalFindPage['documents'] = []
  let afterOrdinal = -1
  let bytes = 0
  for (;;) {
    signal?.throwIfAborted()
    const page = await reads.findPage({ ...query, afterOrdinal }, signal)
    signal?.throwIfAborted()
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
      signal?.throwIfAborted()
      return {
        key,
        revision: query.revision,
        floor: page.floor,
        index: new NativeChatFindIndex(documents)
      }
    }
    afterOrdinal = page.nextOrdinal
  }
}

const MAX_DELTA_CATCHUP_PASSES = 3

async function updateSnapshot(
  reads: Reads,
  snapshot: FindSnapshot,
  query: FindQuery,
  signal: AbortSignal | undefined
): Promise<FindSnapshot | undefined> {
  let after = snapshot.revision.sequence
  let targetSequence = query.revision.sequence
  if (after >= targetSequence) {
    return undefined
  }
  for (let pass = 0; pass < MAX_DELTA_CATCHUP_PASSES && after < targetSequence; pass++) {
    const changed = new Set<string>()
    // Collect all distinct changed IDs across event pages first so each final body is parsed at most once.
    while (after < targetSequence) {
      signal?.throwIfAborted()
      const page = await reads.findPage(
        {
          ...query,
          revision: { ...query.revision, sequence: targetSequence },
          afterOrdinal: -1,
          changes: { after, floor: snapshot.floor }
        },
        signal
      )
      signal?.throwIfAborted()
      if (page.changed || page.rescan || !page.changedIds) {
        return undefined
      }
      for (const id of page.changedIds) {
        changed.add(id)
      }
      if (page.sequence !== undefined && page.sequence > targetSequence) {
        targetSequence = page.sequence
      }
      after = page.nextChange ?? targetSequence
    }
    const updated = new Map<string, JournalFindPage['documents'][number]>()
    let observedSequence = targetSequence
    if (changed.size > 0) {
      const distinctIds = [...changed]
      for (let offset = 0; offset < distinctIds.length; offset += JOURNAL_FIND_PAGE_SIZE) {
        const chunk = distinctIds.slice(offset, offset + JOURNAL_FIND_PAGE_SIZE)
        let afterOrdinal = -1
        for (;;) {
          signal?.throwIfAborted()
          const page = await reads.findPage(
            {
              ...query,
              revision: { ...query.revision, sequence: targetSequence },
              afterOrdinal,
              changedIds: chunk
            },
            signal
          )
          signal?.throwIfAborted()
          if (page.changed || page.rescan || page.floor !== snapshot.floor) {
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
    }
    signal?.throwIfAborted()
    try {
      snapshot.index.apply(changed, updated)
    } catch (error) {
      completed.delete(snapshot.key)
      throw error
    }
    snapshot = { ...snapshot, revision: { ...query.revision, sequence: targetSequence } }
    if (observedSequence <= targetSequence) {
      break
    }
    targetSequence = observedSequence
  }
  return snapshot
}
