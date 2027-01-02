import { bindClaudeRefreshWait } from '../claude-accounts/runtime-auth/claude-refresh-lock'
import {
  assertProviderSpawnAllowed,
  getHostDaemonLaunchSignal,
  isHostShuttingDown
} from '../host/host-shutdown-state'
import { spawnProcess } from '@orca/process-host'
import type { ChildProcess } from 'node:child_process'
import { dirname } from 'node:path'
import type { PipedProcessSpec, ProcessSpec } from '@orca/process-host/process-spec'
import type { ProviderChild } from './provider-child'
import { supervisedPosixLaunch, type ProviderSpawnSpec } from './provider-process-supervisor'
import { DirectProviderChild } from './direct-provider-child'
import { LegacyProviderChild } from './legacy-provider-child'
import { providerOwnershipBootId } from './provider-ownership-journal'
import { DeferredProviderOwner } from './deferred-provider-owner'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import {
  HOST_COLD_START_BUDGET_MS,
  type HostedCwdReporter,
  type ProviderHostRoute
} from './hosted-provider-launch'
import { launchProviderOwnerOnWorker } from './worker-provider-owner-launch'
import { spawnWorkerReadyNow } from '../worker-thread-child-process/worker-thread-child-process'
import {
  WORKER_START_BUDGET_MS,
  dispatchSupervisedOwner,
  makeAdmittedSpawnOwner
} from './provider-process-owner-dispatch'
import {
  StorageAdmissionError,
  applyStorageAdmissionToSpec,
  assertStorageAdmissionDecisionValidForSpawn,
  buildProviderStorageAdmissionPlan,
  createDeniedDecision,
  evaluateStorageAdmission,
  remainingStorageAdmissionBudgetMs,
  resolvePreAdmittedProviderSpec,
  type ProviderSpawnStorageAdmissionOptions,
  type StorageAdmissionAdmittedDecision,
  type StorageAdmissionPlan
} from '../storage-admission'

export type { ProviderSpawnStorageAdmissionOptions }

export type ProviderProcessSpawner = (spec: ProcessSpec) => ChildProcess

let hostRoute: ProviderHostRoute | null = null

type ProviderOwnerLaunch = { file: string; args: string[]; env: Record<string, string> }
export type ProviderOwnerScope = (
  file: string,
  args: string[],
  env: Record<string, string>
) => ProviderOwnerLaunch
let ownerScope: ProviderOwnerScope | null = null
type PrepareOwnerScope = (env: NodeJS.ProcessEnv) => Promise<ProviderOwnerScope | undefined> | null
let prepareOwnerScope: PrepareOwnerScope | undefined

/** Linux hosts install the terminal slice here so native owners leave the app's and daemon's cgroup. */
export function installProviderOwnerScope(
  wrap: ProviderOwnerScope | null,
  prepare?: PrepareOwnerScope
): void {
  ownerScope = wrap
  prepareOwnerScope = prepare
}

/** Only the owner launch changes; the child keeps the original spec for errors and teardown. */
function scopedOwnerSpec(spec: ProviderSpawnSpec, wrap = ownerScope): ProviderSpawnSpec {
  if (!wrap) {
    return spec
  }
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(spec.env)) {
    if (value !== undefined) {
      env[key] = value
    }
  }
  const scoped = wrap(spec.program, spec.args, env)
  return scoped.file === spec.program
    ? spec
    : { ...spec, program: scoped.file, args: scoped.args, env: scoped.env }
}

async function awaitOwnerScopePreparation(
  scopeReady: Promise<ProviderOwnerScope | undefined>,
  signal: AbortSignal,
  guard:
    | {
        decision: StorageAdmissionAdmittedDecision
        plan: StorageAdmissionPlan
        signal: AbortSignal
      }
    | undefined,
  hostCapMs = HOST_COLD_START_BUDGET_MS
): Promise<ProviderOwnerScope | undefined> {
  // Observe late or immediate rejections even if we throw early on an already-expired budget.
  void scopeReady.catch(() => {})
  const remainingAdmissionMs = guard
    ? Math.max(0, guard.decision.monotonicExpiresAtMs - performance.now())
    : Infinity
  const admissionIsTighter = guard !== undefined && remainingAdmissionMs <= hostCapMs
  const timeoutMs = admissionIsTighter ? remainingAdmissionMs : hostCapMs
  if (timeoutMs <= 0) {
    if (guard) {
      throw new StorageAdmissionError(
        createDeniedDecision(
          guard.plan,
          'deadline_exceeded',
          'Storage admission expired before owner scope preparation completed'
        )
      )
    }
    throw new Error('Provider owner scope preparation timed out')
  }
  let timer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([
      waitForPromiseWithSignal(scopeReady, signal).catch((error: unknown) => {
        if (guard?.signal.aborted) {
          throw new StorageAdmissionError(
            createDeniedDecision(
              guard.plan,
              'canceled',
              'Storage admission canceled during owner scope preparation'
            )
          )
        }
        throw error
      }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          if (
            guard &&
            (admissionIsTighter || performance.now() >= guard.decision.monotonicExpiresAtMs)
          ) {
            reject(
              new StorageAdmissionError(
                createDeniedDecision(
                  guard.plan,
                  'deadline_exceeded',
                  'Storage admission expired during owner scope preparation'
                )
              )
            )
            return
          }
          reject(new Error('Provider owner scope preparation timed out'))
        }, timeoutMs)
        timer.unref?.()
      })
    ])
  } finally {
    if (timer) {
      clearTimeout(timer)
    }
  }
}

/** Only desktop composition installs this route; server and remote launchers keep direct spawn. */
export function installProviderProcessHost(
  getClient: ProviderHostRoute['getClient'],
  reportCwd: HostedCwdReporter = () => {},
  coldStart?: Pick<ProviderHostRoute, 'needsColdStart' | 'prepareHost'>
): void {
  hostRoute = { getClient, reportCwd, ...coldStart }
}

/** Shared launch seam; native owners may start under the host, but this runtime owns them. */
export function spawnProviderProcess(
  spec: ProviderSpawnSpec,
  spawnImpl: ProviderProcessSpawner = spawnProcess,
  allowHost = true,
  relayScope?: boolean,
  admissionOptions?: ProviderSpawnStorageAdmissionOptions
): ProviderChild {
  assertProviderSpawnAllowed()
  const bootId = spec.supervised && !spec.scriptOwner ? providerOwnershipBootId() : null
  const child = spawnProviderProcessInner(
    spec,
    spawnImpl,
    allowHost,
    bootId,
    relayScope,
    admissionOptions
  )
  bindClaudeRefreshWait(child, spec)
  return child
}

function spawnProviderProcessInner(
  spec: ProviderSpawnSpec,
  spawnImpl: ProviderProcessSpawner,
  allowHost: boolean,
  bootId: string | null,
  relayScope: boolean | undefined,
  admissionOptions: ProviderSpawnStorageAdmissionOptions | undefined
): ProviderChild {
  const initialRoute = allowHost && hostRoute ? 'provider-hosted' : 'provider-direct'
  const {
    spec: effectiveSpec,
    policyActive,
    admittedDecision,
    plan: admittedPlan
  } = resolvePreAdmittedProviderSpec(spec, initialRoute, admissionOptions)
  if (bootId !== null && policyActive) {
    const signal = admissionOptions?.signal ?? getHostDaemonLaunchSignal()
    const plan = buildProviderStorageAdmissionPlan(effectiveSpec, initialRoute, admissionOptions)
    const owner = new DeferredProviderOwner()
    const child = new DirectProviderChild(owner, effectiveSpec, bootId)
    void evaluateStorageAdmission(plan, {
      deadlineMs: remainingStorageAdmissionBudgetMs(admissionOptions),
      signal,
      ...admissionOptions?.evaluateOptions
    })
      .then(async (decision) => {
        if (decision.status === 'denied') {
          owner.fail(new StorageAdmissionError(decision))
          return
        }
        if (owner.canceled || isHostShuttingDown()) {
          owner.fail(new Error('Provider launch canceled'))
          return
        }
        signal.throwIfAborted()
        assertProviderSpawnAllowed()
        const admitted =
          decision.status === 'admitted'
            ? applyStorageAdmissionToSpec(effectiveSpec, decision)
            : effectiveSpec
        const guard = decision.status === 'admitted' ? { decision, plan, signal } : undefined
        const scopeReady = relayScope === false ? undefined : prepareOwnerScope?.(admitted.env)
        if (scopeReady) {
          const wrap = await awaitOwnerScopePreparation(scopeReady, signal, guard)
          if (owner.canceled || isHostShuttingDown()) {
            owner.fail(new Error('Provider launch canceled'))
            return
          }
          const scoped = scopedOwnerSpec(admitted, wrap)
          if (guard) {
            assertStorageAdmissionDecisionValidForSpawn(
              guard.decision,
              guard.plan,
              guard.signal,
              performance.now(),
              scoped.cwd
            )
          }
          signal.throwIfAborted()
          assertProviderSpawnAllowed()
          const spawnOwner = makeAdmittedSpawnOwner(spawnImpl, scoped, admitted.detached, guard)
          return launchProviderOwnerOnWorker(
            owner,
            scoped,
            spawnOwner,
            spawnImpl === spawnProcess && spawnWorkerReadyNow() ? WORKER_START_BUDGET_MS : 0,
            guard
          )
        }
        const ownerSpec = relayScope === false ? admitted : scopedOwnerSpec(admitted)
        const spawnOwner = makeAdmittedSpawnOwner(spawnImpl, ownerSpec, admitted.detached, guard)
        return dispatchSupervisedOwner(
          owner,
          ownerSpec,
          admitted,
          hostRoute,
          allowHost,
          spawnImpl,
          spawnOwner,
          guard
        )
      })
      .catch((error: unknown) =>
        owner.fail(error instanceof Error ? error : new Error(String(error)))
      )
    return child
  }
  if (policyActive && bootId === null) {
    throw new StorageAdmissionError(
      createDeniedDecision(
        buildProviderStorageAdmissionPlan(effectiveSpec, 'provider-direct', admissionOptions),
        'refused',
        'Unsupervised provider spawn requires a pre-admitted storage decision when policy is active'
      )
    )
  }
  spec = effectiveSpec
  const preAdmittedGuard =
    admittedDecision && admittedPlan
      ? {
          decision: admittedDecision,
          plan: admittedPlan,
          signal: admissionOptions?.signal ?? getHostDaemonLaunchSignal()
        }
      : undefined
  if (bootId !== null) {
    const spawnScoped = (ownerSpec: ProviderSpawnSpec): ChildProcess =>
      makeAdmittedSpawnOwner(spawnImpl, ownerSpec, spec.detached, preAdmittedGuard)()
    const scopeReady = prepareOwnerScope?.(spec.env)
    if (scopeReady) {
      const signal = admissionOptions?.signal ?? getHostDaemonLaunchSignal()
      const prepared = withTimeout(
        waitForPromiseWithSignal(scopeReady, signal),
        HOST_COLD_START_BUDGET_MS,
        undefined
      )
      const ready = prepared.then(() => undefined)
      const owner = new DeferredProviderOwner(ready)
      const child = new DirectProviderChild(owner, spec, bootId)
      const stopWatching = owner.onCanceled(() => owner.fail(new Error('Provider launch canceled')))
      void prepared
        .then((wrap) => {
          stopWatching()
          if (owner.canceled || isHostShuttingDown()) {
            owner.fail(new Error('Provider launch canceled'))
            return
          }
          signal.throwIfAborted()
          assertProviderSpawnAllowed()
          const scoped = scopedOwnerSpec(spec, wrap)
          return launchProviderOwnerOnWorker(
            owner,
            scoped,
            () => spawnScoped(scoped),
            spawnImpl === spawnProcess && spawnWorkerReadyNow() ? WORKER_START_BUDGET_MS : 0,
            preAdmittedGuard
          )
        })
        .catch((error: unknown) =>
          owner.fail(error instanceof Error ? error : new Error(String(error)))
        )
      return Object.assign(child, { ownerScopeReady: ready })
    }
    const ownerSpec = relayScope === false ? spec : scopedOwnerSpec(spec)
    // Only a relay can retry a timed-out scope. Direct launches retain the full startup budget.
    const scoped = relayScope === true && ownerSpec !== spec
    const spawnOwner = (): ChildProcess => spawnScoped(ownerSpec)
    const route =
      allowHost && !(spec.lifetime === 'one-shot' && hostRoute?.needsColdStart?.())
        ? hostRoute
        : null
    const allowWorkerFallback = spawnImpl === spawnProcess && process.platform !== 'win32'
    if (!route && !(allowWorkerFallback && spawnWorkerReadyNow())) {
      return new DirectProviderChild(spawnOwner(), spec, bootId, scoped)
    }
    const owner = new DeferredProviderOwner()
    const child = new DirectProviderChild(owner, spec, bootId, scoped)
    void dispatchSupervisedOwner(
      owner,
      ownerSpec,
      spec,
      hostRoute,
      allowHost,
      spawnImpl,
      spawnOwner,
      preAdmittedGuard
    )
    return child
  }
  if (preAdmittedGuard) {
    assertStorageAdmissionDecisionValidForSpawn(
      preAdmittedGuard.decision,
      preAdmittedGuard.plan,
      preAdmittedGuard.signal
    )
  }
  const raw = spawnImpl(
    spec.supervised
      ? createLegacyProviderSpawnSpec(spec)
      : {
          program: spec.program,
          args: spec.args,
          cwd: spec.cwd,
          env: spec.env,
          detached: spec.detached,
          stdio: ['pipe', 'pipe', 'pipe']
        }
  )
  if (spec.supervised) {
    return new LegacyProviderChild(raw, spec)
  }
  const { stdin, stdout, stderr } = raw
  if (!stdin || !stdout || !stderr) {
    raw.kill('SIGKILL')
    throw new Error('Provider launch did not create its required pipes')
  }
  const child = Object.assign(raw, { stdin, stdout, stderr })
  return child
}

/** The returned child is the legacy supervisor, including its PID and signal semantics. */
function createLegacyProviderSpawnSpec(spec: ProviderSpawnSpec): PipedProcessSpec {
  const legacy = supervisedPosixLaunch(
    { command: spec.command, args: spec.args.slice(7), cwd: spec.cwd },
    spec.env,
    { ...spec, ownerDeathFd: 4 }
  )
  return {
    program: legacy.command,
    args: legacy.args,
    env: legacy.env,
    // Keep the supervisor itself out of untrusted repo cwds (it forwards spec.cwd to the provider).
    cwd: dirname(process.execPath),
    detached: true,
    stdio: ['pipe', 'pipe', 'pipe', 'ipc', 'pipe']
  }
}
