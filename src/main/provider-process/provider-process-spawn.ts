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
import { waitForPromiseWithSignal } from '../../shared/concurrency/abort-signal-reason'
import { withTimeout } from '../../shared/concurrency/promise-timeout-fallback'
import {
  HOST_COLD_START_BUDGET_MS,
  launchProviderOwner,
  type HostedCwdReporter,
  type ProviderHostRoute
} from './hosted-provider-launch'
import { launchProviderOwnerOnWorker } from './worker-provider-owner-launch'
import { PROVIDER_BOOTSTRAP_DEADLINE_MS } from './provider-bootstrap-status'
import { OWNERSHIP_PROOF_WINDOW_MS } from './provider-ownership-launch-proof'
import { spawnWorkerReadyNow } from '../worker-thread-child-process/worker-thread-child-process'

const WORKER_START_BUDGET_MS = PROVIDER_BOOTSTRAP_DEADLINE_MS - OWNERSHIP_PROOF_WINDOW_MS - 1_000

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
  relayScope?: boolean
): ProviderChild {
  assertProviderSpawnAllowed()
  const bootId = spec.supervised && !spec.scriptOwner ? providerOwnershipBootId() : null
  const child = spawnChild(spec, spawnImpl, allowHost, bootId, relayScope)
  bindClaudeRefreshWait(child, spec)
  return child
}

function spawnChild(
  spec: ProviderSpawnSpec,
  spawnImpl: ProviderProcessSpawner,
  allowHost: boolean,
  bootId: string | null,
  relayScope: boolean | undefined
): ProviderChild {
  if (bootId !== null) {
    const spawnScoped = (ownerSpec: ProviderSpawnSpec): ChildProcess =>
      spawnImpl({
        program: ownerSpec.program,
        args: ownerSpec.args,
        cwd: ownerSpec.cwd,
        env: ownerSpec.env,
        detached: spec.detached,
        stdio: ['ignore', 'pipe', 'pipe', 'pipe', 'pipe', 'pipe', 'pipe', 'pipe']
      })
    const scopeReady = prepareOwnerScope?.(spec.env)
    if (scopeReady) {
      const signal = getHostDaemonLaunchSignal()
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
            spawnImpl === spawnProcess && spawnWorkerReadyNow() ? WORKER_START_BUDGET_MS : 0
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
    // One-shot probes have tight caller budgets (e.g. 10s OpenCode model preflight); avoid
    // spending their budget cold-starting a deferred macOS daemon when direct supervision works.
    const route =
      allowHost && !(spec.lifetime === 'one-shot' && hostRoute?.needsColdStart?.())
        ? hostRoute
        : null
    const allowWorkerFallback = spawnImpl === spawnProcess && process.platform !== 'win32'
    if (!route) {
      if (allowWorkerFallback && spawnWorkerReadyNow()) {
        const owner = new DeferredProviderOwner()
        const child = new DirectProviderChild(owner, spec, bootId, scoped)
        void launchProviderOwnerOnWorker(owner, ownerSpec, spawnOwner, WORKER_START_BUDGET_MS)
        return child
      }
      return new DirectProviderChild(spawnOwner(), spec, bootId, scoped)
    }
    const hostColdStartReady =
      route.needsColdStart?.() && route.prepareHost
        ? withTimeout(
            route.prepareHost().catch(() => {}),
            HOST_COLD_START_BUDGET_MS,
            undefined
          )
        : undefined
    const owner = new DeferredProviderOwner(hostColdStartReady)
    const child = new DirectProviderChild(owner, spec, bootId)
    void launchProviderOwner(
      owner,
      ownerSpec,
      route,
      spawnOwner,
      allowWorkerFallback,
      hostColdStartReady
    )
    return child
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
