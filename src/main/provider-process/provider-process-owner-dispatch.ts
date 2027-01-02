import { spawnProcess } from '@orca/process-host'
import type { ChildProcess } from 'node:child_process'
import { assertProviderSpawnAllowed } from '../host/host-shutdown-state'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import {
  HOST_COLD_START_BUDGET_MS,
  launchProviderOwner,
  type ProviderHostRoute
} from './hosted-provider-launch'
import { launchProviderOwnerOnWorker } from './worker-provider-owner-launch'
import { spawnWorkerReadyNow } from '../worker-thread-child-process/worker-thread-child-process'
import { PROVIDER_BOOTSTRAP_DEADLINE_MS } from './provider-bootstrap-status'
import { OWNERSHIP_PROOF_WINDOW_MS } from './provider-ownership-launch-proof'
import type { DeferredProviderOwner } from './deferred-provider-owner'
import type { ProviderSpawnSpec } from './provider-process-supervisor'
import type { ProviderProcessSpawner } from './provider-process-spawn'
import {
  assertStorageAdmissionDecisionValidForSpawn,
  type StorageAdmissionAdmittedDecision,
  type StorageAdmissionPlan
} from '../storage-admission'

export const WORKER_START_BUDGET_MS =
  PROVIDER_BOOTSTRAP_DEADLINE_MS - OWNERSHIP_PROOF_WINDOW_MS - 1_000

export type ProviderAdmissionGuard = {
  decision: StorageAdmissionAdmittedDecision
  plan: StorageAdmissionPlan
  signal: AbortSignal
}

export function makeAdmittedSpawnOwner(
  spawnImpl: ProviderProcessSpawner,
  ownerSpec: ProviderSpawnSpec,
  detached: boolean,
  guard?: ProviderAdmissionGuard
): () => ChildProcess {
  return (): ChildProcess => {
    if (guard) {
      assertStorageAdmissionDecisionValidForSpawn(guard.decision, guard.plan, guard.signal)
      assertProviderSpawnAllowed()
    }
    return spawnImpl({
      program: ownerSpec.program,
      args: ownerSpec.args,
      cwd: ownerSpec.cwd,
      env: ownerSpec.env,
      detached,
      stdio: ['ignore', 'pipe', 'pipe', 'pipe', 'pipe', 'pipe', 'pipe', 'pipe']
    })
  }
}

export function dispatchSupervisedOwner(
  owner: DeferredProviderOwner,
  ownerSpec: ProviderSpawnSpec,
  admitted: ProviderSpawnSpec,
  hostRoute: ProviderHostRoute | null,
  allowHost: boolean,
  spawnImpl: ProviderProcessSpawner,
  spawnOwner: () => ChildProcess,
  guard?: ProviderAdmissionGuard
): Promise<void> | void {
  const route =
    allowHost && !(admitted.lifetime === 'one-shot' && hostRoute?.needsColdStart?.())
      ? hostRoute
      : null
  const allowWorkerFallback = spawnImpl === spawnProcess && process.platform !== 'win32'
  if (!route) {
    if (allowWorkerFallback && spawnWorkerReadyNow()) {
      return launchProviderOwnerOnWorker(
        owner,
        ownerSpec,
        spawnOwner,
        WORKER_START_BUDGET_MS,
        guard
      )
    }
    const direct = spawnOwner()
    if (direct.pid === undefined) {
      direct.once('error', (error) => owner.fail(error))
      return
    }
    owner.attach(direct.pid, new Map(direct.stdio.map((stream, fd) => [fd, stream])))
    return
  }
  const hostColdStartReady =
    route.needsColdStart?.() && route.prepareHost
      ? withTimeout(
          route.prepareHost().catch(() => {}),
          HOST_COLD_START_BUDGET_MS,
          undefined
        )
      : undefined
  return launchProviderOwner(
    owner,
    ownerSpec,
    route,
    spawnOwner,
    allowWorkerFallback,
    hostColdStartReady,
    guard
  )
}
