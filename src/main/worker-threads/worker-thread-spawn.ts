import { basename, dirname, join } from 'node:path'
import { Worker, type WorkerOptions } from 'node:worker_threads'
import {
  isBunCompiledExecutable,
  isBunVirtualPath
} from '../../shared/runtime/bun-compiled-executable'
import { ensureWorkerSendLedger, releaseWorkerSendLedgerSlot } from './worker-send-ledger'
import type { WorkerThreadRole } from './worker-thread-roles'

/** V8's default CodeRange (512 MB on x64) costs every worker ~600 MB of address space, so a few
 * workers exhaust a `ulimit -v` host (#37538). Worker JIT code stays far below this. */
export const WORKER_CODE_RANGE_MB = 64

/** Cap each worker's nursery to 4 MB per semi-space (matching the daemon's --max-semi-space-size=4)
 * so bursty writers don't grow and retain 32+ MB of idle V8 young-generation slack. */
export const WORKER_MAX_YOUNG_GENERATION_MB = 8

/** Main's isolate and its workers share one V8 cage: an uncapped worker that keeps allocating fills
 * it and aborts the app. Capped, it ends alone with ERR_WORKER_OUT_OF_MEMORY while main has headroom.
 * Measured workers stay under ~100 MB. A launch-time --max-old-space-size V8 flag overrides it. */
export const MAIN_WORKER_HEAP_LIMIT_MB = 512
/** Utility hosts run lightweight workers inside a tighter cap so bursts can't bloat RSS. */
export const UTILITY_WORKER_HEAP_LIMIT_MB = 256

/** Owners of unflushed durable writes: losing one mid-session would drop writes silently. */
const UNCAPPED_MAIN_ROLES: ReadonlySet<WorkerThreadRole> = new Set([
  'orca-bots-db',
  'orca-journal-sql-writer',
  'orca-profile-state-backup',
  'orca-profile-state-writer'
])

/** Utility workers whose real-world corpora legitimately exceed 512 MB (large usage scans, full-transcript forks). */
const UNCAPPED_UTILITY_ROLES: ReadonlySet<WorkerThreadRole> = new Set([
  'orca-claude-rewind-transcript',
  'orca-usage-scan'
])

/** Utility workers that build up to 64 MiB serialized replies and need 512 MB GC headroom. */
const HEAVY_UTILITY_WORKER_ROLES: ReadonlySet<WorkerThreadRole> = new Set([
  'orca-journal-sql-reader'
])

/** Cap workers in Electron main and utility processes; leave durable writers, heavy corpus scanners, and plain CLI/daemon uncapped. */
function defaultHeapLimit(role: WorkerThreadRole): { maxOldGenerationSizeMb?: number } {
  if (UNCAPPED_MAIN_ROLES.has(role)) {
    return {}
  }
  if (process.type === 'browser') {
    return { maxOldGenerationSizeMb: MAIN_WORKER_HEAP_LIMIT_MB }
  }
  if (process.type === 'utility') {
    if (UNCAPPED_UTILITY_ROLES.has(role)) {
      return {}
    }
    return {
      maxOldGenerationSizeMb: HEAVY_UTILITY_WORKER_ROLES.has(role)
        ? MAIN_WORKER_HEAP_LIMIT_MB
        : UTILITY_WORKER_HEAP_LIMIT_MB
    }
  }
  return {}
}

export type WorkerThreadObserver = {
  /** Runs before construction: a worker copies environment data when it is created. */
  beforeSpawn: () => void
  spawned: (worker: Worker, role: WorkerThreadRole) => void
}

let observer: WorkerThreadObserver | undefined
/** Thread id per spawned worker; owners may strip every listener (removeAllListeners). */
const spawned = new Map<Worker, number>()

/** Main-process diagnostics watch every worker without this module importing them. */
export function observeWorkerThreads(next: WorkerThreadObserver): void {
  observer = next
}

/** Node sets threadId to -1 once the thread is gone, whatever listeners remain. */
function releaseExitedWorkers(): void {
  for (const [worker, threadId] of spawned) {
    if (worker.threadId === -1) {
      spawned.delete(worker)
      releaseWorkerSendLedgerSlot(threadId)
    }
  }
}

export function spawnWorkerThread(
  filename: string | URL,
  options: WorkerOptions & { name: WorkerThreadRole }
): Worker {
  releaseExitedWorkers()
  ensureWorkerSendLedger()
  try {
    observer?.beforeSpawn()
  } catch {
    // Diagnostics never fail a spawn.
  }
  const resolvedFilename =
    !options.eval &&
    typeof filename === 'string' &&
    !isBunVirtualPath(filename) &&
    isBunCompiledExecutable()
      ? join(dirname(process.execPath), basename(filename))
      : filename
  const worker = new Worker(resolvedFilename, {
    ...options,
    resourceLimits: {
      codeRangeSizeMb: WORKER_CODE_RANGE_MB,
      maxYoungGenerationSizeMb: WORKER_MAX_YOUNG_GENERATION_MB,
      ...defaultHeapLimit(options.name),
      ...options.resourceLimits
    }
  })
  spawned.set(worker, worker.threadId)
  try {
    observer?.spawned(worker, options.name)
  } catch {
    // Diagnostics never fail a spawn.
  }
  // After the observer's listeners, so a failure report still reads this worker's ledger entry.
  worker.once('exit', releaseExitedWorkers)
  return worker
}
