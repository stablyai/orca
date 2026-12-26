import { parentPort, workerData } from 'node:worker_threads'
import { lstat, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { isPathInsideOrEqual } from '../../../../shared/file-access/cross-platform-path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { resolveCodexCommandForSpawn } from '../../../codex-cli/command'
import { admitTranscriptPath } from '../../../native-chat/transcript-discovery/transcript-path-admission'
import { listHostCodexRolloutHomes } from './codex-host-rollout-homes'
import { rolloutMatchesThread } from './codex-provider-history-rollout-id'
import SyncDatabase from '../../../sqlite/sync-database'
import { findNewestCodexStateDbPath, resolveCodexSqliteHome } from '../index/codex-state-db'
import { installWorkerSendLedger } from '../../../worker-threads/worker-send-ledger'
import { createCodexRolloutHistoryReferences } from './codex-rollout-history-references'
import type {
  CodexHistoryHomes,
  CodexHistoryThread,
  CodexRolloutReferencesRequest,
  CodexRolloutReferencesResponse,
  CodexRolloutReferencesWorkerData
} from './codex-rollout-history-references-protocol'

installWorkerSendLedger('orca-codex-rollout-references')

if (!parentPort) {
  throw new Error('Codex rollout references worker must run with a parent port.')
}
const port = parentPort
const data: Partial<CodexRolloutReferencesWorkerData> | null = workerData
const cachePath = data?.cachePath
if (typeof cachePath !== 'string') {
  throw new Error('Codex rollout references worker needs its cache path.')
}
const controller = new AbortController()
const references = createCodexRolloutHistoryReferences(cachePath, controller.signal)

/** Reads the exact thread row that Codex's own archive/delete command would target. */
function readCodexHistoryThread(
  codexHomePath: string,
  sessionId: string,
  sqliteHomeEnv: string | null
): CodexHistoryThread | null {
  const path = findNewestCodexStateDbPath(resolveCodexSqliteHome(codexHomePath, sqliteHomeEnv))
  if (!path) {
    return null
  }
  const database = new SyncDatabase(path, {
    foreignReadOnly: true,
    fileMustExist: true,
    timeout: 250
  })
  try {
    const row = database
      .prepare('SELECT rollout_path, archived FROM threads WHERE id = ?')
      .get(sessionId)
    if (!row) {
      return null
    }
    if (typeof row.rollout_path !== 'string' || (row.archived !== 0 && row.archived !== 1)) {
      throw new Error('Invalid Codex history thread')
    }
    return { filePath: row.rollout_path, databasePath: path, archived: row.archived === 1 }
  } finally {
    database.close()
  }
}

async function outsideProtectedRoots(path: string, protectedRoots: readonly string[]) {
  const canonical = await realpath(path).catch((error: unknown) => {
    if (isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  })
  if (!canonical) {
    return false
  }
  for (const root of protectedRoots) {
    const realRoot = await realpath(root).catch((error: unknown) => {
      if (isDefinitiveAbsence(error)) {
        return root
      }
      throw error
    })
    if (isPathInsideOrEqual(root, path) || isPathInsideOrEqual(realRoot, canonical)) {
      return false
    }
  }
  return true
}

async function resolveIndexedRolloutFile(path: string): Promise<string | null> {
  const variants = path.endsWith('.jsonl') ? [path, `${path}.zst`] : [path]
  for (const candidate of variants) {
    try {
      return (await lstat(candidate)).isFile() ? candidate : null
    } catch (error) {
      if (!isDefinitiveAbsence(error)) {
        throw error
      }
    }
  }
  return null
}

async function indexedThreadIsSafe(
  indexed: CodexHistoryThread,
  home: string,
  sessionId: string,
  { homes, protectedRoots }: CodexHistoryHomes
): Promise<boolean> {
  const { databasePath } = indexed
  const filePath = await resolveIndexedRolloutFile(indexed.filePath)
  if (
    !filePath ||
    !rolloutMatchesThread(filePath, sessionId) ||
    !(await outsideProtectedRoots(filePath, protectedRoots)) ||
    !(await outsideProtectedRoots(databasePath, protectedRoots)) ||
    !(await outsideProtectedRoots(home, protectedRoots)) ||
    !(await lstat(filePath)).isFile()
  ) {
    return false
  }
  const archiveRoot = join(home, 'archived_sessions')
  const archiveTarget = await admitTranscriptPath(home, archiveRoot)
  if (archiveTarget?.relativePath !== 'archived_sessions') {
    return false
  }
  const admitted = await Promise.all(
    homes.map(async (candidate) => ({
      database: await admitTranscriptPath(candidate, databasePath),
      active: await admitTranscriptPath(join(candidate, 'sessions'), filePath),
      archived: await admitTranscriptPath(join(candidate, 'archived_sessions'), filePath)
    }))
  )
  return (
    admitted.some(({ database }) => database?.relativePath) &&
    admitted.some(({ active, archived }) => active?.relativePath || archived?.relativePath)
  )
}

async function run(request: Exclude<CodexRolloutReferencesRequest, { op: 'abort' }>) {
  switch (request.op) {
    case 'scan':
      return references.scan(request.homes)
    case 'refresh':
      return references.refresh(request.homes, request.verifyOnly)
    case 'getIncompleteReasons':
      return references.getIncompleteReasons ? references.getIncompleteReasons() : []
    case 'isReferenced':
      return references.isReferenced(request.rolloutId)
    case 'hasAttachedChild':
      return references.hasAttachedChild(request.threadId)
    case 'forget':
      return references.forget(request.rolloutId, request.threadId)
    case 'readHistoryThread':
      controller.signal.throwIfAborted()
      return readCodexHistoryThread(request.home, request.sessionId, request.sqliteHomeEnv)
    case 'resolveHistoryCommand':
      return resolveCodexCommandForSpawn()
    case 'listHistoryHomes':
      return listHostCodexRolloutHomes(request.settings, request.additionalHomes)
    case 'isHistoryThreadSafe':
      return indexedThreadIsSafe(request.thread, request.home, request.sessionId, request.ownership)
    case 'save':
      await references.save()
      return undefined
  }
}

let queue = Promise.resolve()
port.on('message', (request: CodexRolloutReferencesRequest) => {
  if (request.op === 'abort') {
    controller.abort()
    return
  }
  queue = queue.then(async () => {
    let response: CodexRolloutReferencesResponse
    try {
      response = { id: request.id, ok: true, value: await run(request) }
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error))
      response = { id: request.id, ok: false, name: failure.name, message: failure.message }
    }
    port.postMessage(response)
  })
})
