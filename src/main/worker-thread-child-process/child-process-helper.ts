import type { WorkerRequestTransport } from '../worker-threads/worker-thread-transport'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../worker-threads/worker-thread-entry-path'
import { ChildProcessHelperTransport } from './child-process-helper-transport'
import {
  CHILD_PROCESS_WORKER_ENTRY,
  createChildProcessWorker
} from './child-process-worker-factory'

/** After this many lost helpers, launches stay on the worker thread for the rest of the run. */
const MAX_HELPER_LOSSES = 3

let enabled = false
let losses = 0

/** libuv 1.53 launches with posix_spawn, which copies no page tables; older versions fork. */
export function launchCopiesPageTables(
  platform: NodeJS.Platform = process.platform,
  versions: Readonly<Record<string, string | undefined>> = process.versions
): boolean {
  if (platform !== 'linux' || versions.bun || !versions.uv) {
    return false
  }
  const parts = versions.uv.split('.')
  const major = Number(parts[0])
  const minor = Number(parts[1])
  return major === 1 && minor < 53
}

/** Returns false where a helper would not help, leaving launches as they are. */
export function enableChildProcessHelper(): boolean {
  enabled = process.env.ORCA_CHILD_PROCESS_HELPER_DISABLED !== '1' && launchCopiesPageTables()
  return enabled
}

export function childProcessHelperActive(): boolean {
  return enabled && losses < MAX_HELPER_LOSSES
}

export function createChildProcessHost(): WorkerRequestTransport {
  if (!childProcessHelperActive()) {
    return createChildProcessWorker()
  }
  const entryPath = resolveWorkerThreadEntryPath(
    currentWorkerEntryLayout(__dirname),
    CHILD_PROCESS_WORKER_ENTRY
  )
  return new ChildProcessHelperTransport(entryPath, (answered) => {
    // One that never started won't start next time either.
    losses = answered ? losses + 1 : MAX_HELPER_LOSSES
    if (!childProcessHelperActive()) {
      console.warn('[child-process-helper] unavailable; launching from the worker thread instead')
    }
  })
}

export function isHelper(
  transport: WorkerRequestTransport | null
): transport is ChildProcessHelperTransport {
  return transport instanceof ChildProcessHelperTransport
}

/** Hands out one host, moving on from a stalled one once its replacement answers. */
export function replaceWhenStalled<T extends { readonly stalled: boolean; isReady(): boolean }>(
  create: () => T
): () => T {
  let current: T | null = null
  let replacement: T | null = null
  return () => {
    current ??= create()
    if (current.stalled) {
      replacement ??= create()
    }
    // Until it answers, callers would launch on the main thread, which the same folder could block.
    // Once the stalled helper is gone, the old host would start a second one.
    if (replacement && (!current.stalled || replacement.isReady())) {
      current = replacement
      replacement = null
    }
    return current
  }
}
