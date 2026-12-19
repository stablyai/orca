import type { CleanupEphemeralVmRuntimeResult } from './runtime-service'
import type { EphemeralVmRuntimeRecord } from '../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtimes'

type CleanupInFlight = {
  controller: AbortController
  promise: Promise<CleanupEphemeralVmRuntimeResult>
}

const cleanupInFlight = new Map<string, CleanupInFlight>()
const pendingCleanups = new Set<{ key: string; controller: AbortController }>()

// Keep queue waiters separate so a destroy ahead of them never joins a request waiting on it.
export async function queueEphemeralVmRuntimeCleanup(args: {
  userDataPath: string
  runtimeId: string
  run: (signal: AbortSignal) => Promise<EphemeralVmRuntimeRecord>
}): Promise<EphemeralVmRuntimeRecord> {
  const pending = { key: cleanupKey(args), controller: new AbortController() }
  pendingCleanups.add(pending)
  try {
    return await args.run(pending.controller.signal)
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
      pending.controller.abort()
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
