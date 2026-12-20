import { isAbsolute } from 'node:path'
import { isMainThread } from 'node:worker_threads'
import { PrioritySemaphore } from '../../shared/concurrency/priority-semaphore'
import { awaitWithinDeadline } from '../../shared/concurrency/promise-timeout-fallback'
import { MAX_QUEUED_CALLS } from './port-scan-command-client'
import { runNativeSocketCommand } from './linux-native-socket-client'
import { recordSidecarWorker, type SidecarWorkerOutcome } from '../sidecar-worker/telemetry'

export type SocketListing = { holders: { pid: number; inode: number }[]; seen: number }

const MAX_HOLDERS = 4096
const NATIVE_BUDGET_MS = 250
// Reserve enough of the deadline for a real attempt after waiting in line.
const QUEUE_WAIT_MS = 150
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
  if (inodes.length > MAX_HOLDERS || !inodes.every((n) => Number.isSafeInteger(n) && n > 0)) {
    return fallback('capacity')
  }
  const input = JSON.stringify({ parent: process.pid, inodes })
  if (input.length > 64 * 1024) {
    return fallback('capacity')
  }
  if (listings.pendingCount >= MAX_QUEUED_CALLS) {
    return fallback('capacity')
  }
  const start = performance.now()
  const end = start + NATIVE_BUDGET_MS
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
    if (performance.now() - start >= QUEUE_WAIT_MS) {
      return fallback('capacity')
    }
    const probe = await awaitWithinDeadline(findSidecar(), end, () => performance.now())
    if (!probe.ok) {
      return fallback('timeout')
    }
    const binary = probe.value
    if (!binary || !isAbsolute(binary)) {
      return fallback('unavailable')
    }
    const timeoutMs = end - performance.now()
    if (timeoutMs <= 0) {
      return fallback('timeout')
    }
    const command = runNativeSocketCommand(binary, input, Date.now() + Math.ceil(timeoutMs))
    const result = await awaitWithinDeadline(
      command.catch(() => null),
      end,
      () => performance.now()
    )
    if (!result.ok || performance.now() >= end) {
      return fallback('timeout')
    }
    if (!result.value?.ok) {
      return fallback(result.value?.timedOut ? 'timeout' : 'failure')
    }
    const listing: unknown = JSON.parse(result.value.stdout)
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
