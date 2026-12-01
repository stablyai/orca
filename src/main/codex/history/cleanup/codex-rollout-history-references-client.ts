import { join } from 'node:path'
import type { Worker } from 'node:worker_threads'
import { spawnWorkerThread } from '../../../worker-threads/worker-thread-spawn'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../../../worker-threads/worker-thread-entry-path'
import { getOrcaUserDataPath } from '../../configuration/homes/codex-home-paths'
import type { FreedForkParents } from './codex-rollout-fork-links'
import type { CodexRolloutHistoryReferences } from './codex-rollout-history-references'
import type {
  CodexRolloutReferencesRequest,
  CodexRolloutReferencesResponse,
  CodexRolloutReferencesWorkerData
} from './codex-rollout-history-references-protocol'

const WORKER_FILENAME = 'codex-rollout-history-references-worker-entry.js'

export function codexRolloutHistoryCachePath(): string {
  return join(getOrcaUserDataPath(), 'codex-rollout-history-bases.json')
}

type Pending = { resolve: (value: unknown) => void; reject: (error: Error) => void }
type Call = Exclude<CodexRolloutReferencesRequest, { op: 'abort' }>
type CallBody = Call extends infer C ? (C extends Call ? Omit<C, 'id'> : never) : never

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
 * The backfill's one-shot fork index, run in its own worker thread so walking large rollout
 * directories stays off Electron main. `close` terminates the worker once the sweep finishes.
 */
export function createCodexRolloutHistoryReferencesClient(
  signal: AbortSignal,
  createWorker: (data: CodexRolloutReferencesWorkerData) => Worker = (data) =>
    spawnWorkerThread(
      resolveWorkerThreadEntryPath(currentWorkerEntryLayout(__dirname), WORKER_FILENAME),
      { name: 'orca-codex-rollout-references', workerData: data }
    )
): CodexRolloutHistoryReferences & { close(): Promise<void> } {
  const pending = new Map<number, Pending>()
  let nextId = 0
  let worker: Worker | null = null
  let failure: Error | null = null
  const scannedHomes = new Map<string, boolean>()

  const fail = (error: Error): void => {
    failure ??= error
    for (const call of pending.values()) {
      call.reject(failure)
    }
    pending.clear()
  }

  const start = (): Worker => {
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

  const onAbort = (): void => worker?.postMessage({ op: 'abort' })
  signal.addEventListener('abort', onAbort, { once: true })

  const call = (body: CallBody): Promise<unknown> => {
    if (failure) {
      return Promise.reject(failure)
    }
    try {
      if (body.op !== 'save') {
        signal.throwIfAborted()
      }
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
    scan: async (homes) => {
      const key = homes.join('\0')
      const cached = scannedHomes.get(key)
      if (cached !== undefined) {
        return cached
      }
      const complete = (await call({ op: 'scan', homes })) === true
      scannedHomes.set(key, complete)
      return complete
    },
    isReferenced: async (rolloutId) => (await call({ op: 'isReferenced', rolloutId })) !== false,
    hasAttachedChild: async (threadId) =>
      (await call({ op: 'hasAttachedChild', threadId })) !== false,
    forget: async (rolloutId, threadId) => {
      const freed = await call({ op: 'forget', rolloutId, threadId })
      return isFreedForkParents(freed) ? freed : { base: null, attachedParent: null }
    },
    save: async () => {
      if (worker && !failure) {
        await call({ op: 'save' }).catch((error: unknown) => {
          console.warn('[workspace-cleanup] Could not save the Codex fork scan:', error)
        })
      }
    },
    close: async () => {
      signal.removeEventListener('abort', onAbort)
      const active = worker
      worker = null
      failure ??= new Error('Codex rollout references closed')
      await active?.terminate()
    }
  }
}
