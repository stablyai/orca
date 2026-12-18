import { dirname, isAbsolute } from 'node:path'
import { isMainThread } from 'node:worker_threads'
import { PrioritySemaphore } from '../../shared/concurrency/priority-semaphore'
import { awaitWithinDeadline } from '../../shared/concurrency/promise-timeout-fallback'
import { runProcessSpecOnPosixWorkerStrict } from '../git/command-runner/process-capture/strict-posix-worker-run'
import { recordSidecarWorker, type SidecarWorkerOutcome } from '../sidecar-worker/telemetry'
import { hasWarmSpawnWorker } from '../worker-thread-child-process/worker-thread-child-process'

export type SocketListing = { holders: { pid: number; inode: number }[]; seen: number }

const MAX_HOLDERS = 4096
const NATIVE_BUDGET_MS = 1200
// Leave room in the port worker queue if a stalled attempt sends its waiters to fallback.
const MAX_NATIVE_WAITERS = 3
const QUEUE_WAIT_MS = 250
const listings = new PrioritySemaphore(1)
let failed = false

function isListing(input: unknown, wanted: Set<number>): input is SocketListing {
  return (
    typeof input === 'object' &&
    input !== null &&
    'holders' in input &&
    Array.isArray(input.holders) &&
    input.holders.length <= MAX_HOLDERS &&
    'seen' in input &&
    typeof input.seen === 'number' &&
    Number.isSafeInteger(input.seen) &&
    input.seen >= input.holders.length &&
    input.holders.every(
      (row) => Number.isSafeInteger(row?.pid) && row.pid > 0 && wanted.has(row.inode)
    )
  )
}

async function findSidecar(): Promise<string | null> {
  if (process.env.ORCA_SIDECAR_BIN) {
    return process.env.ORCA_SIDECAR_BIN
  }
  const { startRustSidecarProbe } =
    await import('../ipc/filesystem/watcher-process/child-lifecycle/rust-sidecar-discovery')
  return startRustSidecarProbe()
}

function fallback(reason: SidecarWorkerOutcome): undefined {
  if (reason === 'timeout' || reason === 'failure' || reason === 'invalid') {
    failed = true
  }
  recordSidecarWorker('socket-holders', reason)
  return undefined
}

export async function nativeSocketListing(
  inodes: number[],
  wanted: Set<number>
): Promise<SocketListing | undefined> {
  if (process.platform !== 'linux' || !isMainThread || failed) {
    return
  }
  const enabled = process.env.ORCA_RUST_WORKERS
  if (!enabled) {
    return
  }
  if (enabled !== '1' && !enabled.split(',').includes('socket-holders')) {
    return fallback('disabled')
  }
  if (!hasWarmSpawnWorker()) {
    return fallback('unavailable')
  }
  if (inodes.length > MAX_HOLDERS || !inodes.every((n) => Number.isSafeInteger(n) && n > 0)) {
    return fallback('capacity')
  }
  const input = JSON.stringify({ parent: process.pid, inodes })
  if (input.length > 64 * 1024) {
    return fallback('capacity')
  }
  if (listings.pendingCount >= MAX_NATIVE_WAITERS) {
    return fallback('capacity')
  }
  let release: () => void
  try {
    release = await listings.acquire(0, AbortSignal.timeout(QUEUE_WAIT_MS))
  } catch {
    return fallback('capacity')
  }
  try {
    if (failed) {
      return
    }
    const end = performance.now() + NATIVE_BUDGET_MS
    const probe = await awaitWithinDeadline(findSidecar(), end, () => performance.now())
    if (!probe.ok) {
      return fallback('timeout')
    }
    const binary = probe.value
    if (!binary || !isAbsolute(binary) || !hasWarmSpawnWorker()) {
      return fallback('unavailable')
    }
    const timeoutMs = end - performance.now()
    if (timeoutMs <= 0) {
      return fallback('timeout')
    }
    const result = await runProcessSpecOnPosixWorkerStrict({
      program: binary,
      args: ['socket-holders'],
      cwd: dirname(binary),
      detached: false,
      input,
      timeoutMs,
      maxOutputBytes: 256 * 1024,
      killOnOutputLimit: true
    })
    if (result.timedOut) {
      return fallback('timeout')
    }
    if (result.code !== 0 || result.signal || result.outputTruncated) {
      return fallback('failure')
    }
    const listing: unknown = JSON.parse(result.stdout)
    if (listing === null) {
      return fallback('capacity')
    }
    if (!isListing(listing, wanted)) {
      return fallback('invalid')
    }
    if (listing.seen === 0) {
      return fallback('unavailable')
    }
    recordSidecarWorker('socket-holders', 'ready')
    return listing
  } catch (error) {
    return fallback(error instanceof SyntaxError ? 'invalid' : 'failure')
  } finally {
    release()
  }
}
