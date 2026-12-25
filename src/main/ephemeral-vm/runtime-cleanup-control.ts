import { listEphemeralVmRuntimesCachedAsync } from '../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtime-store-async'
import { writeEphemeralVmRuntimeStatus } from '../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtime-store-mutations'
import { ephemeralVmFailure } from '../../shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-failure-copy'
import type { EphemeralVmRuntimeRecord } from '../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtimes'
import type {
  CleanupEphemeralVmRuntimeArgs,
  CleanupEphemeralVmRuntimeResult
} from './runtime-service'

type CleanupInFlight = {
  controller: AbortController
  promise: Promise<CleanupEphemeralVmRuntimeResult>
  expectedWorkspaceId?: string | null
}

const cleanupInFlight = new Map<string, CleanupInFlight>()
const lifecycleInFlight = new Set<string>()

export async function readActiveEphemeralVmRuntime(
  args: Pick<CleanupEphemeralVmRuntimeArgs, 'userDataPath' | 'runtimeId' | 'expectedWorkspaceId'>
) {
  const runtime = (await listEphemeralVmRuntimesCachedAsync(args.userDataPath)).find(
    (entry) => entry.id === args.runtimeId
  )
  if (!runtime?.recipeResult || runtime.status === 'provisioning') {
    throw new Error(`Ephemeral VM runtime never finished provisioning: ${args.runtimeId}`)
  }
  if (
    runtime.status === 'cleanup_pending' ||
    runtime.status === 'cleanup_failed' ||
    runtime.status === 'cleaned' ||
    runtime.cleanupStatus === 'succeeded'
  ) {
    throw new Error('VM cleanup has already started.')
  }
  if (
    args.expectedWorkspaceId !== undefined &&
    args.expectedWorkspaceId !== (runtime.workspaceId ?? null)
  ) {
    throw new Error('VM workspace ownership changed.')
  }
  return { ...runtime, recipeResult: runtime.recipeResult }
}

/** Covers the recipe and its connection changes, which must finish before the VM is destroyed. */
export async function runEphemeralVmWorkspaceLifecycle<T>(
  runtime: { userDataPath: string; runtimeId: string },
  run: () => Promise<T>
): Promise<T> {
  const key = cleanupKey(runtime)
  if (cleanupInFlight.has(key) || lifecycleInFlight.has(key)) {
    throw new Error('Another VM lifecycle operation is in progress.')
  }
  lifecycleInFlight.add(key)
  try {
    return await run()
  } finally {
    lifecycleInFlight.delete(key)
  }
}

export function runControlledEphemeralVmRuntimeCleanup(args: {
  userDataPath: string
  runtimeId: string
  expectedWorkspaceId?: string | null
  signal?: AbortSignal
  run: (signal: AbortSignal) => Promise<CleanupEphemeralVmRuntimeResult>
}): Promise<CleanupEphemeralVmRuntimeResult> {
  const key = cleanupKey(args)
  if (lifecycleInFlight.has(key)) {
    return Promise.reject(
      new Error('Another VM lifecycle operation is in progress; retry cleanup after it finishes.')
    )
  }
  const existing = cleanupInFlight.get(key)
  if (existing) {
    if (args.expectedWorkspaceId !== existing.expectedWorkspaceId) {
      return Promise.reject(new Error('VM cleanup is already checking a different owner.'))
    }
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
  const inFlight = { controller, promise, expectedWorkspaceId: args.expectedWorkspaceId }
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

export async function stopEphemeralVmRuntimeCleanup(args: {
  userDataPath: string
  runtimeId: string
}): Promise<EphemeralVmRuntimeRecord> {
  const cleanup = cleanupInFlight.get(cleanupKey(args))
  if (cleanup) {
    cleanup.controller.abort()
    return (await cleanup.promise).runtime
  }
  return runEphemeralVmWorkspaceLifecycle(args, async () => {
    const runtime = (await listEphemeralVmRuntimesCachedAsync(args.userDataPath)).find(
      (entry) => entry.id === args.runtimeId
    )
    if (!runtime) {
      throw new Error(`Unknown ephemeral VM runtime: ${args.runtimeId}`)
    }
    if (runtime.cleanupStatus !== 'running') {
      return runtime
    }
    return writeEphemeralVmRuntimeStatus(
      args.userDataPath,
      runtime.id,
      {
        status: 'cleanup_failed',
        cleanupStatus: 'failed',
        cleanupLastError: ephemeralVmFailure('cleanupInterrupted')
      },
      { status: runtime.status }
    )
  })
}

function cleanupKey(args: { userDataPath: string; runtimeId: string }): string {
  return `${args.userDataPath}\0${args.runtimeId}`
}
