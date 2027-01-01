import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { abortSignalReason } from '#shared/concurrency/abort-signal-reason'
import { spawnWorkerThread } from '../../../worker-threads/worker-thread-spawn'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../../../worker-threads/worker-thread-entry-path'
import { getOrcaUserDataPath } from '../../configuration/homes/codex-home-paths'
import type { FreedForkParents } from './codex-rollout-fork-links'
import type {
  CodexForkIndexIncompleteReason,
  CodexRolloutHistoryReferences
} from './codex-rollout-history-references-contract'
import type {
  CodexRolloutReferencesRequest,
  CodexRolloutReferencesResponse,
  CodexRolloutReferencesWorkerData
} from './codex-rollout-history-references-protocol'

const WORKER_FILENAME = 'codex-rollout-history-references-worker-entry.js'

export type ReferencesWorker = {
  on(event: 'message', listener: (value: CodexRolloutReferencesResponse) => void): unknown
  on(event: 'error', listener: (error: Error) => void): unknown
  on(event: 'exit', listener: (code: number) => void): unknown
  postMessage(value: CodexRolloutReferencesRequest): void
  terminate(): Promise<number>
}

export function codexRolloutHistoryCachePath(): string {
  return join(getOrcaUserDataPath(), 'codex-rollout-history-bases.json')
}

type Pending = { resolve: (value: unknown) => void; reject: (error: Error) => void }
type Call = Exclude<CodexRolloutReferencesRequest, { op: 'abort' }>
type CallBody = Call extends infer C ? (C extends Call ? Omit<C, 'id'> : never) : never

async function findAbsentRoots(homes: readonly string[]): Promise<string[]> {
  const absent: string[] = []
  for (const home of homes) {
    for (const subdir of ['sessions', 'archived_sessions'] as const) {
      const root = join(home, subdir)
      try {
        await lstat(root)
      } catch (error) {
        if (isDefinitiveAbsence(error)) {
          absent.push(root)
        }
      }
    }
  }
  return absent
}

async function anyRootAppeared(roots: readonly string[]): Promise<boolean> {
  for (const root of roots) {
    try {
      await lstat(root)
      return true
    } catch (error) {
      if (!isDefinitiveAbsence(error)) {
        return true
      }
    }
  }
  return false
}

function isIncompleteReasonList(
  value: unknown
): value is readonly CodexForkIndexIncompleteReason[] {
  return (
    Array.isArray(value) &&
    value.every(
      (item) =>
        item === 'readError' ||
        item === 'emptyPlainWithCompressedSibling' ||
        item === 'archiveRestoredDuringScan'
    )
  )
}

function isFreedForkParents(value: unknown): value is FreedForkParents {
  return (
    typeof value === 'object' &&
    value !== null &&
    ('base' in value ? value.base === null || typeof value.base === 'string' : false) &&
    ('attachedParent' in value
      ? value.attachedParent === null || typeof value.attachedParent === 'string'
      : false)
  )
}

/**
 * The backfill's fork index, run in its own worker thread so walking large rollout
 * directories stays off Electron main. `close` terminates the worker once the sweep finishes.
 */
export function createCodexRolloutHistoryReferencesClient(
  signal: AbortSignal,
  createWorker: (data: CodexRolloutReferencesWorkerData) => ReferencesWorker = (data) =>
    spawnWorkerThread(
      resolveWorkerThreadEntryPath(currentWorkerEntryLayout(__dirname), WORKER_FILENAME),
      { name: 'orca-codex-rollout-references', workerData: data }
    )
): CodexRolloutHistoryReferences & { close(): Promise<void> } {
  const pending = new Map<number, Pending>()
  let nextId = 0
  let worker: ReferencesWorker | null = null
  let failure: Error | null = null
  const scannedHomes = new Map<string, { complete: boolean; absentRoots: string[] }>()
  let cachedReasons: readonly CodexForkIndexIncompleteReason[] | null = null

  const fail = (error: Error): void => {
    failure ??= error
    for (const call of pending.values()) {
      call.reject(failure)
    }
    pending.clear()
  }

  const start = (): ReferencesWorker => {
    const started = createWorker({ cachePath: codexRolloutHistoryCachePath() })
    started.on('message', (response: CodexRolloutReferencesResponse) => {
      const call = pending.get(response.id)
      pending.delete(response.id)
      if (!call) {
        return
      }
      if (response.ok) {
        call.resolve(response.value)
      } else {
        call.reject(Object.assign(new Error(response.message), { name: response.name }))
      }
    })
    started.on('error', (error) => fail(error instanceof Error ? error : new Error(String(error))))
    started.on('exit', (code) =>
      fail(new Error(`Codex rollout references worker exited (${code})`))
    )
    return started
  }

  const onAbort = (): void => fail(abortSignalReason(signal))
  signal.addEventListener('abort', onAbort, { once: true })

  const call = (body: CallBody): Promise<unknown> => {
    if (failure) {
      return Promise.reject(failure)
    }
    try {
      signal.throwIfAborted()
      worker ??= start()
    } catch (error) {
      return Promise.reject(error)
    }
    const id = (nextId += 1)
    const active = worker
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject })
      active.postMessage({ ...body, id })
    })
  }

  return {
    scan: async (homes, imported = []) => {
      signal.throwIfAborted()
      const roots = [...homes, ...imported]
      const key = roots.join('\0')
      const cached = scannedHomes.get(key)
      if (cached !== undefined) {
        if (cached.absentRoots.length === 0 || !(await anyRootAppeared(cached.absentRoots))) {
          return cached.complete
        }
        scannedHomes.delete(key)
      }
      const absentBefore = await findAbsentRoots(roots)
      cachedReasons = null
      let complete = (await call({ op: 'scan', homes, imported })) === true
      const absentAfter = await findAbsentRoots(roots)
      // If a root was absent before scan and appeared during scan, re-scan once so the worker walks it.
      if (absentBefore.some((root) => !absentAfter.includes(root))) {
        complete = (await call({ op: 'scan', homes, imported })) === true && complete
      }
      scannedHomes.set(key, { complete, absentRoots: absentAfter })
      return complete
    },
    refresh: async (homes, verifyOnly) =>
      (await call({ op: 'refresh', homes, verifyOnly })) === true,
    getIncompleteReasons: async () => {
      if (cachedReasons !== null) {
        return cachedReasons
      }
      const value = await call({ op: 'getIncompleteReasons' })
      cachedReasons = isIncompleteReasonList(value) ? value : []
      return cachedReasons
    },
    isReferenced: async (rolloutId) => (await call({ op: 'isReferenced', rolloutId })) !== false,
    hasAttachedChild: async (threadId) =>
      (await call({ op: 'hasAttachedChild', threadId })) !== false,
    forget: async (rolloutId, threadId) => {
      const freed = await call({ op: 'forget', rolloutId, threadId })
      return isFreedForkParents(freed) ? freed : { base: null, attachedParent: null }
    },
    save: async () => {
      if (worker && !failure && !signal.aborted) {
        await call({ op: 'save' }).catch((error: unknown) => {
          console.warn('[workspace-cleanup] Could not save the Codex fork scan:', error)
        })
      }
    },
    close: async () => {
      signal.removeEventListener('abort', onAbort)
      const active = worker
      worker = null
      fail(new Error('Codex rollout references closed'))
      await active?.terminate()
    }
  }
}
