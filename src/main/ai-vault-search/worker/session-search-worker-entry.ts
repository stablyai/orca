import { CJK_SCHEDULE_PENDING_SQL } from '../storage/session-search-schema'
import { SessionSearchToolPurge } from '../storage/session-search-tool-purge'
import { readIndexGeneration } from '../storage/session-search-index-generation'
import { parentPort } from 'node:worker_threads'
import SyncDatabase from '../../sqlite/sync-database'
import { withSpan, setActiveSink } from '../../observability/tracer'
import { SessionSearchStore } from '../storage/session-search-store'
import type { SessionSearchStateCounts } from '../storage/session-search-store-types'
import { SessionSearchEngine } from '../query/session-search-engine'
import { createSessionSearchService } from '../session-search-service'
import type { SessionSearchFileWrite } from '../storage/session-search-index-writer'
import type { TranscriptSessionIdentity } from '../../ai-vault/transcripts/session-transcript-consumers'
import type * as Protocol from './session-search-worker-protocol'
import { readSessionSearchSnapshotRows } from './session-search-worker-snapshot-rows'
import { SqliteIdleShrinkTimer } from '../../sqlite/row-cache/sqlite-idle-shrink-timer'
import { installWorkerSendLedger } from '../../worker-threads/worker-send-ledger'

installWorkerSendLedger('orca-session-search')

setActiveSink({
  push: (trace) => parentPort?.postMessage({ id: 0, trace }),
  flush() {},
  close() {}
})

let store: SessionSearchStore | null = null
let toolPurge: SessionSearchToolPurge | null = null
let reader: SyncDatabase | null = null
let engine: SessionSearchEngine | null = null
let dataVersion: unknown
let counts: SessionSearchStateCounts = {
  current: 0,
  due: 0,
  failed: 0,
  messages: 0,
  sessionsByAgent: {}
}
const sessionsByAgent = new Map<string, number>()

function syncSessionsByAgentFromCounts(): void {
  sessionsByAgent.clear()
  for (const [agent, count] of Object.entries(counts.sessionsByAgent)) {
    if (count > 0) {
      sessionsByAgent.set(agent, count)
    }
  }
}

function adjustStateCount(state: 'current' | 'due' | 'failed', deltaBy: number): void {
  if (state === 'current') {
    counts.current += deltaBy
  } else if (state === 'due') {
    counts.due += deltaBy
  } else {
    counts.failed += deltaBy
  }
}

const files = new Map<string, Protocol.SessionSearchSnapshotRow>()
const writes = new Map<
  number,
  { write: SessionSearchFileWrite; ref: { identity: TranscriptSessionIdentity | null } }
>()
const handlePaths = new Map<number, string>()

function discardWrite(handle: number): void {
  writes.get(handle)?.write.discard()
  writes.delete(handle)
  handlePaths.delete(handle)
}

function rows(path?: string): Protocol.SessionSearchSnapshotRow[] {
  return store ? readSessionSearchSnapshotRows(store.connection, path) : []
}
function snapshot(): Protocol.SessionSearchSnapshotRow[] {
  if (!store) {
    return []
  }
  const db = store.connection
  const observed = db.pragma('data_version', { simple: true })
  // A downgraded writer can append again after the first repair. Consume
  // pending messages and snapshot the forced reread cursors in one transaction.
  db.exec('BEGIN IMMEDIATE')
  try {
    if (db.prepare('SELECT 1 FROM cjk_unchecked_messages LIMIT 1').get()) {
      db.exec(CJK_SCHEDULE_PENDING_SQL)
    }
    const snapshot = rows()
    counts = store.stateCounts()
    syncSessionsByAgentFromCounts()
    db.exec('COMMIT')
    files.clear()
    for (const row of snapshot) {
      files.set(row.path, row)
    }
    dataVersion = observed
    return snapshot
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}
function delta(path: string) {
  const previous = files.get(path)
  const row = rows(path)[0] ?? null
  let agentsChanged = false
  if (previous) {
    adjustStateCount(previous.state, -1)
    if (previous.agent) {
      const nextCount = (sessionsByAgent.get(previous.agent) ?? 0) - 1
      if (nextCount > 0) {
        sessionsByAgent.set(previous.agent, nextCount)
      } else {
        sessionsByAgent.delete(previous.agent)
      }
      agentsChanged = true
    }
  }
  if (row) {
    adjustStateCount(row.state, 1)
    if (row.agent) {
      sessionsByAgent.set(row.agent, (sessionsByAgent.get(row.agent) ?? 0) + 1)
      agentsChanged = true
    }
    files.set(path, row)
  } else {
    files.delete(path)
  }
  if (agentsChanged) {
    const nextByAgent: Record<string, number> = {}
    for (const [agent, count] of sessionsByAgent) {
      nextByAgent[agent] = count
    }
    counts.sessionsByAgent = nextByAgent
  }
  return { path, row }
}
async function execute({
  id,
  command: c
}: Protocol.SearchWorkerRequest): Promise<Protocol.SearchWorkerResponse> {
  if (c.op === 'open') {
    if (c.reader) {
      reader = new SyncDatabase(c.path, { readonly: true, fileMustExist: true })
      reader.pragma('busy_timeout = 5000')
      engine = new SessionSearchEngine(reader, { retentionCutoffMs: c.cutoff })
      reader.pragma('query_only = ON')
      return { id }
    }
    const onMessagesChanged = (n: number): void => {
      counts.messages += n
      parentPort?.postMessage({
        id: 0,
        counts,
        generation: readIndexGeneration(store!.connection)
      })
    }
    const onError = (error: unknown): never => {
      throw error
    }
    store = new SessionSearchStore(c.path, onError, onMessagesChanged)
    // Why: worker retirement closes the connection and its maintenance together.
    toolPurge = new SessionSearchToolPurge(
      store.connection,
      () => false,
      onMessagesChanged,
      onError
    )
    void toolPurge.request()
    store.setRetentionCutoffMs(c.cutoff)
    return { id, snapshot: snapshot(), counts, generation: readIndexGeneration(store.connection) }
  }
  if (c.op === 'query') {
    if (!engine) {
      throw new Error('Search reader is not open')
    }
    const service = createSessionSearchService({
      engine,
      indexer: {
        status: () => {
          throw new Error('Reader has no indexer')
        },
        reconcile: async () => undefined
      }
    })
    return {
      id,
      result: await withSpan('aiVault.search.query', () => service.search(c.request, c.scope))
    }
  }
  if (!store) {
    throw new Error('Search writer is not open')
  }
  let reset: Protocol.SessionSearchSnapshotRow[] | undefined
  // Why: SQLite data_version changes only for foreign commits, including legacy writers' generation bumps.
  if (dataVersion !== store.connection.pragma('data_version', { simple: true })) {
    for (const { write } of writes.values()) {
      write.discard()
    }
    writes.clear()
    handlePaths.clear()
    reset = snapshot()
    void toolPurge?.request()
  }
  let path: string | undefined
  let accepted = true
  switch (c.op) {
    case 'begin': {
      handlePaths.set(c.handle, c.candidate.file.path)
      const ref: { identity: TranscriptSessionIdentity | null } = { identity: null }
      const write = store.beginWrite(c.candidate, c.mode, c.offset, () => ref.identity)
      if (write) {
        writes.set(c.handle, { write, ref })
      }
      accepted = write !== null
      break
    }
    case 'batch': {
      const entry = writes.get(c.handle)
      accepted = !!entry
      if (entry) {
        entry.ref.identity = c.identity
        entry.write.addPrepared!(c.rows, c.hash)
      }
      break
    }
    case 'finish': {
      const entry = writes.get(c.handle)
      entry?.write.addPrepared!([], c.hash)
      accepted = !!entry && entry.write.commit(c.outcome)
      writes.delete(c.handle)
      if (accepted) {
        const path = handlePaths.get(c.handle)
        if (path) {
          store.setFileState(path, 'current')
        }
      }
      break
    }
    case 'discard':
      discardWrite(c.handle)
      break
    case 'state':
      store.setFileState(c.path, c.state, c.mtime)
      path = c.path
      break
    case 'remove':
      store.removeFile(c.path)
      path = c.path
      break
    case 'updateAntigravity': {
      const updated = store.applyAntigravityUpdate(c.update)
      return {
        id,
        accepted: true,
        snapshot: reset,
        deltas: updated.length > 0 ? updated.map(delta) : undefined,
        counts,
        generation: readIndexGeneration(store.connection)
      }
    }
    case 'purge': {
      store.setRetentionCutoffMs(c.cutoff)
      const before = [...files.keys()]
      await withSpan('aiVault.search.retentionPurge', () => store!.purgeOlderThan(c.cutoff))
      const remaining = new Map(rows().map((row) => [row.path, row]))
      const deltas = before.filter((p) => !remaining.has(p)).map(delta)
      return {
        id,
        snapshot: reset,
        deltas,
        counts,
        generation: readIndexGeneration(store.connection)
      }
    }
    case 'sync':
      break
  }
  if (c.op === 'batch' || c.op === 'finish') {
    // A named chunk can commit before EOF; publish its partial cursor immediately.
    path = handlePaths.get(c.handle)
  }
  if (c.op === 'begin') {
    handlePaths.set(c.handle, c.candidate.file.path)
  }
  if (c.op === 'finish' || c.op === 'discard') {
    handlePaths.delete(c.handle)
  }
  return {
    id,
    accepted,
    snapshot: reset,
    deltas: path ? [delta(path)] : undefined,
    counts,
    generation: readIndexGeneration(store.connection)
  }
}
const idleShrink = new SqliteIdleShrinkTimer()
let pendingCount = 0
let lane = Promise.resolve()
parentPort?.on('close', () => idleShrink.clear())
parentPort?.on('message', (request: Protocol.SearchWorkerRequest) => {
  pendingCount += 1
  idleShrink.clear()
  lane = lane.then(async () => {
    try {
      parentPort?.postMessage(await execute(request))
    } catch (error) {
      const command = request.command
      if ('handle' in command) {
        discardWrite(command.handle)
      }
      parentPort?.postMessage({
        id: request.id,
        accepted: false,
        failure:
          command.op === 'begin' ||
          command.op === 'batch' ||
          command.op === 'finish' ||
          command.op === 'updateAntigravity'
            ? 'write'
            : undefined,
        error: error instanceof Error ? error.message : 'Session search failed'
      })
    } finally {
      pendingCount -= 1
      if (pendingCount === 0) {
        idleShrink.schedule(() =>
          pendingCount === 0 && writes.size === 0 ? (reader ?? store?.connection ?? null) : null
        )
      }
    }
  })
})
