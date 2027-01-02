import { basename, dirname, join } from 'node:path'
import {
  getEnvironmentData,
  setEnvironmentData,
  Worker,
  type WorkerOptions
} from 'node:worker_threads'
import {
  isBunAotExecutable,
  isBunCompiledExecutable,
  isBunVirtualPath
} from '#shared/runtime/bun-compiled-executable'
import { ensureWorkerSendLedger, releaseWorkerSendLedgerSlot } from './worker-send-ledger'
import { workerThreadName, type WorkerThreadRole } from './worker-thread-roles'

const BUN_AOT_HOST_ENV_DATA_KEY = 'orca:bun-aot-host'
const BUN_COMPILED_HOST_ENV_DATA_KEY = 'orca:bun-compiled-host'

/** True inside a Bun AOT binary AND inside disk-loaded worker threads spawned by one. */
export function isBunAotHostProcess(): boolean {
  if (isBunAotExecutable()) {
    return true
  }
  return 'bun' in process.versions && getEnvironmentData(BUN_AOT_HOST_ENV_DATA_KEY) === true
}

/** True inside any compiled Bun binary (AOT or non-AOT) AND disk-loaded worker threads spawned by one. */
export function isBunCompiledHostProcess(): boolean {
  if (isBunCompiledExecutable()) {
    return true
  }
  return 'bun' in process.versions && getEnvironmentData(BUN_COMPILED_HOST_ENV_DATA_KEY) === true
}

/** V8's default CodeRange (512 MB on x64) costs every worker ~600 MB of address space, so a few
 * workers exhaust a `ulimit -v` host (#37538). Worker JIT code stays far below this. */
export const WORKER_CODE_RANGE_MB = 64

/** Cap each worker's nursery to 4 MB per semi-space (matching the daemon's --max-semi-space-size=4)
 * so bursty writers don't grow and retain 32+ MB of idle V8 young-generation slack. */
export const WORKER_MAX_YOUNG_GENERATION_MB = 8
const LIGHTWEIGHT_WORKER_CODE_RANGE_MB = 16
const LIGHTWEIGHT_WORKER_MAX_YOUNG_GENERATION_MB = 2

/** Small control, checkpoint, and metadata workers that never need a 64 MB code range or 8 MB nursery. */
const LIGHTWEIGHT_WORKER_ROLES: ReadonlySet<WorkerThreadRole> = new Set([
  'orca-browser-extension-manifest',
  'orca-codex-project-trust',
  'orca-command-path-directory',
  'orca-cookie-source-sites',
  'orca-environment-store',
  'orca-imessage',
  'orca-journal-checkpoint',
  'orca-missing-path-look',
  'orca-orchestration-checkpoint',
  'orca-orchestration-schema-prep',
  'orca-page-metadata',
  'orca-row-cache-checkpoint',
  'orca-speech-migration',
  'orca-warp-theme-parser'
])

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

/** Utility workers whose real-world corpora legitimately exceed 512 MB (large usage scans, legacy journal imports, full-transcript forks). */
const UNCAPPED_UTILITY_ROLES: ReadonlySet<WorkerThreadRole> = new Set([
  'orca-claude-rewind-transcript',
  'orca-journal-sql-reader',
  'orca-usage-scan'
])

/** Cap workers in Electron main and lightweight utility processes; leave durable writers, heavy corpus roles, and plain CLI/daemon uncapped. */
function defaultHeapLimit(role: WorkerThreadRole): { maxOldGenerationSizeMb?: number } {
  if (UNCAPPED_MAIN_ROLES.has(role)) {
    return {}
  }
  if (process.type === 'browser') {
    return { maxOldGenerationSizeMb: MAIN_WORKER_HEAP_LIMIT_MB }
  }
  if (process.type === 'utility' && !UNCAPPED_UTILITY_ROLES.has(role)) {
    return { maxOldGenerationSizeMb: UTILITY_WORKER_HEAP_LIMIT_MB }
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

function compiledBunWorkerEntry(entry: string, isSource: boolean): string {
  if (isSource) {
    // Marks the source as ready to run: Bun otherwise caches 4 KB and up in the user's ~/.bun.
    return `// @bun @bun-cjs\n(function(exports, require, module, __filename, __dirname) {${entry}\n})`
  }
  return isBunVirtualPath(entry) ? entry : join(dirname(process.execPath), basename(entry))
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
    typeof filename === 'string' && isBunCompiledExecutable()
      ? compiledBunWorkerEntry(filename, options.eval === true)
      : filename
  const bunAotHost = isBunAotHostProcess()
  if (bunAotHost) {
    setEnvironmentData(BUN_AOT_HOST_ENV_DATA_KEY, true)
  }
  if (isBunCompiledHostProcess()) {
    setEnvironmentData(BUN_COMPILED_HOST_ENV_DATA_KEY, true)
  }
  const lightweight = LIGHTWEIGHT_WORKER_ROLES.has(options.name)
  const workerOptions: WorkerOptions & { smol?: boolean } = {
    ...options,
    name: workerThreadName(options.name),
    ...(bunAotHost ? { smol: true } : {}),
    resourceLimits: {
      codeRangeSizeMb: lightweight ? LIGHTWEIGHT_WORKER_CODE_RANGE_MB : WORKER_CODE_RANGE_MB,
      maxYoungGenerationSizeMb: lightweight
        ? LIGHTWEIGHT_WORKER_MAX_YOUNG_GENERATION_MB
        : WORKER_MAX_YOUNG_GENERATION_MB,
      ...defaultHeapLimit(options.name),
      ...options.resourceLimits
    }
  }
  const worker = new Worker(resolvedFilename, workerOptions)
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
