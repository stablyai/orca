import type { ChildProcess } from 'node:child_process'
import type { DeferredProviderOwner } from './deferred-provider-owner'
import { ProviderOwnerListener } from './provider-owner-channels'
import type { ProviderSpawnSpec } from './provider-process-supervisor'
import {
  spawnProviderOwnerOnWorkerThread,
  spawnWorkerReadyNow,
  whenSpawnWorkerReady
} from '../worker-thread-child-process/worker-thread-child-process'
import type { WorkerThreadProviderOwnerAdmission } from '../worker-thread-child-process/worker-thread-child-process-protocol'
import {
  StorageAdmissionError,
  assertStorageAdmissionDecisionValidForSpawn,
  createDeniedDecision,
  isStorageAdmissionDenialError,
  type StorageAdmissionAdmittedDecision,
  type StorageAdmissionPlan
} from '../storage-admission'

export type WorkerProviderAdmissionGuard = {
  decision: StorageAdmissionAdmittedDecision
  plan: StorageAdmissionPlan
  signal: AbortSignal
}

const WORKER_READY_WAIT_MS = 500

function withDeadline<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  if (timeoutMs <= 0) {
    // The caller falls back on rejection, so a late failure of the dropped promise must stay handled.
    promise.catch(() => {})
    return Promise.reject(new Error('Worker provider launch timed out'))
  }
  let timer: NodeJS.Timeout | undefined
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Worker provider launch timed out')), timeoutMs)
    })
  ]).finally(() => {
    clearTimeout(timer)
  })
}

function workerOwnerEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  return Object.fromEntries(
    Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined)
  )
}

function launchOnMain(owner: DeferredProviderOwner, spawnHere: () => ChildProcess): void {
  let child: ChildProcess
  try {
    child = spawnHere()
  } catch (error) {
    owner.fail(error instanceof Error ? error : new Error(String(error)))
    return
  }
  if (child.pid === undefined) {
    child.once('error', (error) => owner.fail(error))
    return
  }
  owner.attach(child.pid, new Map(child.stdio.map((stream, fd) => [fd, stream])))
}

/** Spawns the native provider owner on the POSIX child-process worker so posix_spawn stays off main.
 * Falls back to `spawnHere` on main if the worker is not ready or fails before owner attach. */
export async function launchProviderOwnerOnWorker(
  owner: DeferredProviderOwner,
  spec: ProviderSpawnSpec,
  spawnHere: () => ChildProcess,
  timeoutMs: number,
  guard?: WorkerProviderAdmissionGuard
): Promise<void> {
  if (owner.canceled) {
    owner.fail(new Error('Provider launch canceled'))
    return
  }
  if (guard) {
    try {
      assertStorageAdmissionDecisionValidForSpawn(
        guard.decision,
        guard.plan,
        guard.signal,
        performance.now(),
        spec.cwd
      )
    } catch (error) {
      owner.fail(error instanceof Error ? error : new Error(String(error)))
      return
    }
  }
  if (process.platform === 'win32' || timeoutMs <= 0) {
    launchOnMain(owner, spawnHere)
    return
  }
  const deadline = performance.now() + timeoutMs
  const remainingMs = (): number => {
    const base = Math.max(0, deadline - performance.now())
    if (!guard) {
      return base
    }
    return Math.min(base, Math.max(0, guard.decision.monotonicExpiresAtMs - performance.now()))
  }
  if (!spawnWorkerReadyNow()) {
    const ready = await withDeadline(
      whenSpawnWorkerReady(),
      Math.min(WORKER_READY_WAIT_MS, remainingMs())
    ).catch(() => false)
    if (owner.canceled) {
      owner.fail(new Error('Provider launch canceled'))
      return
    }
    if (guard) {
      try {
        assertStorageAdmissionDecisionValidForSpawn(
          guard.decision,
          guard.plan,
          guard.signal,
          performance.now(),
          spec.cwd
        )
      } catch (error) {
        owner.fail(error instanceof Error ? error : new Error(String(error)))
        return
      }
    }
    if (!ready || remainingMs() === 0) {
      launchOnMain(owner, spawnHere)
      return
    }
  }
  const listener = new ProviderOwnerListener()
  const requestController = new AbortController()
  const onGuardAbort = (): void => {
    requestController.abort(guard?.signal.reason)
  }
  if (guard?.signal.aborted) {
    requestController.abort(guard.signal.reason)
  } else {
    guard?.signal.addEventListener('abort', onGuardAbort, { once: true })
  }
  let attached = false
  try {
    const path = await listener.listen()
    if (owner.canceled) {
      throw new Error('Provider launch canceled')
    }
    let storageAdmission: WorkerThreadProviderOwnerAdmission | undefined
    if (guard) {
      assertStorageAdmissionDecisionValidForSpawn(
        guard.decision,
        guard.plan,
        guard.signal,
        performance.now(),
        spec.cwd
      )
      // Sample hrtime before performance.now so any pause between reads only shortens the deadline.
      const nowHrtimeNs = process.hrtime.bigint()
      const nowPerfMs = performance.now()
      const admissionRemainingMs = guard.decision.monotonicExpiresAtMs - nowPerfMs
      const remainingNs =
        Number.isFinite(admissionRemainingMs) && admissionRemainingMs > 0
          ? BigInt(Math.floor(admissionRemainingMs * 1_000_000))
          : 0n
      if (remainingNs <= 0n) {
        throw new StorageAdmissionError(
          createDeniedDecision(
            guard.plan,
            'deadline_exceeded',
            'Storage admission expired before worker spawn'
          )
        )
      }
      storageAdmission = {
        attemptId: guard.plan.attemptId,
        deadlineAtEpochMs: Date.now() + admissionRemainingMs,
        deadlineHrtimeNs: (nowHrtimeNs + remainingNs).toString(),
        canonicalCwd: guard.decision.canonicalCwd
      }
    }
    if (remainingMs() === 0) {
      throw new Error('Worker provider launch timed out')
    }
    const { pid } = await withDeadline(
      spawnProviderOwnerOnWorkerThread(
        {
          nonce: listener.nonce,
          path,
          program: spec.program,
          args: spec.args,
          cwd: spec.cwd,
          env: workerOwnerEnv(spec.env),
          ...(storageAdmission ? { storageAdmission } : {})
        },
        requestController.signal
      ),
      remainingMs()
    )
    if (!Number.isSafeInteger(pid) || pid <= 1) {
      throw new Error('Worker provider launch returned no process')
    }
    const pipes = await withDeadline(listener.ready, remainingMs())
    attached = true
    owner.attach(pid, pipes)
  } catch (error) {
    requestController.abort()
    void listener.ready.then(
      (pipes) => pipes.forEach((pipe) => pipe.destroy()),
      () => {}
    )
    await listener.close()
    const admissionExpiredOrCanceled =
      guard && (guard.signal.aborted || performance.now() >= guard.decision.monotonicExpiresAtMs)
    if (attached || owner.canceled || isStorageAdmissionDenialError(error)) {
      owner.fail(error instanceof Error ? error : new Error('Provider could not start'))
    } else if (admissionExpiredOrCanceled) {
      owner.fail(
        new StorageAdmissionError(
          createDeniedDecision(
            guard.plan,
            guard.signal.aborted ? 'canceled' : 'deadline_exceeded',
            guard.signal.aborted
              ? 'Storage admission canceled before worker spawn'
              : 'Storage admission expired before worker spawn'
          )
        )
      )
    } else {
      launchOnMain(owner, spawnHere)
    }
  } finally {
    guard?.signal.removeEventListener('abort', onGuardAbort)
  }
}
