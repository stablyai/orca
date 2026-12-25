import type { CleanupEphemeralVmRuntimeResult } from './runtime-service'
import type { EphemeralVmRuntimeRecord } from '../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtimes'

type CleanupInFlight = {
  controller: AbortController
  promise: Promise<CleanupEphemeralVmRuntimeResult>
}

const cleanupInFlight = new Map<string, CleanupInFlight>()
const pendingCleanups = new Set<{ key: string; stop: () => void }>()

// Keep queue waiters separate so a destroy ahead of them never joins a request waiting on it.
export async function queueEphemeralVmRuntimeCleanup(args: {
  userDataPath: string
  runtimeId: string
  enqueue: (cleanup: () => Promise<EphemeralVmRuntimeRecord>) => Promise<EphemeralVmRuntimeRecord>
  run: (signal: AbortSignal) => Promise<EphemeralVmRuntimeRecord>
  stopped: () => EphemeralVmRuntimeRecord
}): Promise<EphemeralVmRuntimeRecord> {
  const controller = new AbortController()
  const cancelled = Promise.withResolvers<EphemeralVmRuntimeRecord>()
  let started = false
  const pending = {
    key: cleanupKey(args),
    stop() {
      controller.abort()
      // Once started, let the actual cleanup report its outcome.
      if (!started) {
        cancelled.resolve(args.stopped())
      }
    }
  }
  pendingCleanups.add(pending)
  try {
    const queued = args.enqueue(() => {
      if (controller.signal.aborted) {
        return cancelled.promise
      }
      started = true
      return args.run(controller.signal)
    })
    return await Promise.race([queued, cancelled.promise])
  } finally {
    pendingCleanups.delete(pending)
  }
}

export function runControlledEphemeralVmRuntimeCleanup(args: {
  userDataPath: string
  runtimeId: string
  signal?: AbortSignal
  run: (signal: AbortSignal) => Promise<CleanupEphemeralVmRuntimeResult>
}): Promise<CleanupEphemeralVmRuntimeResult> {
  const key = cleanupKey(args)
  const existing = cleanupInFlight.get(key)
  if (existing) {
    return existing.promise
  }

  const controller = new AbortController()
  const forwardAbort = (): void => controller.abort()
  if (args.signal?.aborted) {
    forwardAbort()
  } else {
    args.signal?.addEventListener('abort', forwardAbort, { once: true })
  }
  const promise = args.run(controller.signal)
  const inFlight = { controller, promise }
  cleanupInFlight.set(key, inFlight)
  const forget = (): void => {
    args.signal?.removeEventListener('abort', forwardAbort)
    if (cleanupInFlight.get(key) === inFlight) {
      cleanupInFlight.delete(key)
    }
  }
  void promise.then(forget, forget)
  return promise
}

export function stopEphemeralVmRuntimeCleanup(args: {
  userDataPath: string
  runtimeId: string
}): Promise<CleanupEphemeralVmRuntimeResult> | null {
  const key = cleanupKey(args)
  for (const pending of pendingCleanups) {
    if (pending.key === key) {
      pendingCleanups.delete(pending)
      pending.stop()
    }
  }
  const cleanup = cleanupInFlight.get(key)
  if (!cleanup) {
    return null
  }
  cleanup.controller.abort()
  return cleanup.promise
}

function cleanupKey(args: { userDataPath: string; runtimeId: string }): string {
  return `${args.userDataPath}\0${args.runtimeId}`
}
