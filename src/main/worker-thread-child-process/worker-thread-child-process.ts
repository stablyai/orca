import { assertWslNotLatchedAbsent } from '@orca/process-host/wsl-not-installed-latch'
import type {
  WorkerThreadChildSpec,
  WorkerThreadProviderOwnerSpec
} from './worker-thread-child-process-protocol'
import { isWorkerChildStdinWriteError, WorkerThreadChildProcess } from './worker-thread-child-stdin'
import {
  createHostedChildProcessWorker,
  createInProcessChildProcessWorker,
  type ChildProcessWorkerSpawner
} from './worker-thread-child-env-sync'
import {
  ChildProcessHostRouter,
  usesReadOnlyGitHost,
  type WorkerRouteSpec
} from './child-process-host-router'
import {
  IDLE_TEARDOWN_MS,
  WORKER_CHILD_ABANDONED_CODE,
  WorkerThreadChildProcessHost,
  type WorkerHostBreakerOptions
} from './worker-thread-child-process-host'

export {
  ChildProcessHostRouter,
  IDLE_TEARDOWN_MS,
  isWorkerChildStdinWriteError,
  usesReadOnlyGitHost,
  WORKER_CHILD_ABANDONED_CODE,
  WorkerThreadChildProcess,
  WorkerThreadChildProcessHost
}
export type { ChildProcessWorkerSpawner, WorkerHostBreakerOptions, WorkerRouteSpec }
export type { WorkerChildEnvPreset } from './worker-thread-child-process-protocol'

// #27362: Windows code-integrity hashing can block CreateProcessW for seconds on the calling loop. Spawn in a worker and fail closed if unavailable (#11161).

const HOSTED_BREAKER_INITIAL_COOLDOWN_MS = 5_000
const HOSTED_BREAKER_MAX_COOLDOWN_MS = 60_000

export function isAbandonedWorkerChildError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error
    ? error.code === WORKER_CHILD_ABANDONED_CODE
    : false
}

let sharedRouter: ChildProcessHostRouter | null = null
let hostedSpawner: ChildProcessWorkerSpawner | null = null

function createHostedHost(spawner: ChildProcessWorkerSpawner): WorkerThreadChildProcessHost {
  return new WorkerThreadChildProcessHost(
    () => createHostedChildProcessWorker(__dirname, spawner),
    {
      breaker: {
        initialCooldownMs: HOSTED_BREAKER_INITIAL_COOLDOWN_MS,
        maxCooldownMs: HOSTED_BREAKER_MAX_COOLDOWN_MS
      }
    }
  )
}

const router = (): ChildProcessHostRouter =>
  (sharedRouter ??= new ChildProcessHostRouter(
    new WorkerThreadChildProcessHost(() => createInProcessChildProcessWorker(__dirname)),
    hostedSpawner ? createHostedHost(hostedSpawner) : null
  ))

export function setChildProcessWorkerSpawner(spawner: ChildProcessWorkerSpawner | null): void {
  hostedSpawner = spawner
  if (sharedRouter) {
    sharedRouter.setHosted(spawner ? createHostedHost(spawner) : null)
  }
}

const workerDisabled = (): boolean => process.env.ORCA_CHILD_PROCESS_WORKER_DISABLED === '1'

export function spawnProcessOnWorkerThread(spec: WorkerThreadChildSpec): WorkerThreadChildProcess {
  // The worker has its own module state, so only main knows WSL was proven absent.
  assertWslNotLatchedAbsent(spec.program)
  return router().spawn(spec)
}

/** Resolves true once a spawn would reach a worker that loaded its entry; false means spawn locally. */
export function whenSpawnWorkerReady(spec?: WorkerRouteSpec): Promise<boolean> {
  return workerDisabled() ? Promise.resolve(false) : router().whenReady(spec)
}

/** Never waits: false while the worker boots (the boot starts), so the caller spawns locally meanwhile. */
export function spawnWorkerReadyNow(spec?: WorkerRouteSpec): boolean {
  return !workerDisabled() && router().isReady(spec)
}

export function spawnProviderOwnerOnWorkerThread(
  spec: WorkerThreadProviderOwnerSpec
): Promise<{ pid: number }> {
  return router().spawnProviderOwner(spec)
}

/** True when a spawn now would reach a live worker; callers that must not fail can spawn locally instead. */
export function canSpawnOnWorkerThread(spec?: WorkerRouteSpec): boolean {
  return router().available(spec)
}
