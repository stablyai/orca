import {
  agentHookBirthAdmission,
  AGENT_HOOK_CONSENT_ACTIVE,
  parseAgentHookRoute,
  type AgentHookAdmission,
  type AgentHookConsentGlobalSettings
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { getAppEnvironment, hasAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { awaitWithinDeadline } from '../../../shared/concurrency/promise-timeout-fallback'
import type { AgentHookProfileCheckedDetail } from '../../../shared/telemetry/schemas/telemetry-agent-hook-consent-schemas'
import { isHostShuttingDown, onHostShutdown } from '../../startup/quit/host-shutdown-state'
import type { LoginShellAgentHomeAdoptResult as AdoptResult } from './agent-home-login-shell'
import type { BirthProofRolloutOutcome } from './agent-hook-birth-proof-rollout'
import type {
  LocalAgentHookFootprintOptions,
  LocalAgentHookFootprintResult as FootprintResult
} from './local-agent-hook-footprint'
import { orcaRootTraceAtEntry, type OrcaRootTrace } from './orca-root-trace'

const FOOTPRINT_WAIT_MS = 2_000
const TOTAL_WAIT_MS = 2_500
const control = (
  rolloutConfig: BirthProofRolloutOutcome['rolloutConfig']
): BirthProofRolloutOutcome => ({ admission: agentHookBirthAdmission('control'), rolloutConfig })

export type AgentHookBirthProofObservation = {
  detail: AgentHookProfileCheckedDetail
  durationMs: number
  settings: AgentHookConsentGlobalSettings | null
  writeFailure?: { error: unknown }
}
export type AgentHookBirthProofObserver = (observation: AgentHookBirthProofObservation) => void
type BirthProofOutcome = FootprintResult | 'home_unknown'

let pendingProof: Promise<void> | null = null
let demandRequested = false
let releaseRolloutWait: (() => void) | null = null
let cancelActiveForTests: (() => void) | null = null
let resetLoadedRolloutForTests: (() => void) | null = null
let observer: AgentHookBirthProofObserver | null = null
let pendingObservation: AgentHookBirthProofObservation | null = null
let observationDone = false

function publishObservation(obs: AgentHookBirthProofObservation): void {
  // First settled outcome wins; a late read or retry cannot report again.
  if (observationDone || pendingObservation) {
    return
  }
  if (!observer) {
    pendingObservation = obs
    return
  }
  observationDone = true
  try {
    observer(obs)
  } catch (error) {
    console.warn('[agent-hooks] birth-proof observer failed:', error)
  }
}

/** Consume an already-settled birth-proof observation once, or deliver the future one once on settlement. */
export function setAgentHookBirthProofObserver(next: AgentHookBirthProofObserver | null): void {
  observer = next
  if (next && pendingObservation) {
    const obs = pendingObservation
    pendingObservation = null
    publishObservation(obs)
  }
}

/** Set only while a profile created by this launch is still being checked; a hook writer waits for it. */
export const pendingAgentHookBirthProof = (): Promise<void> | null => pendingProof

/** Foreground/launch waiter: awaits footprint only, settling any pending rollout fetch at once. */
export function demandPendingAgentHookBirthProof(): Promise<void> | null {
  if (pendingProof) {
    demandRequested = true
    releaseRolloutWait?.()
  }
  return pendingProof
}

/** Resolves `ready` directly when no check is pending, or waits for both. */
export function joinPendingAgentHookBirthProof(ready: Promise<unknown>): Promise<unknown> {
  const proof = demandPendingAgentHookBirthProof()
  return proof ? Promise.all([ready, proof]) : ready
}

/** Runs `run` synchronously when no check is pending, or after the check settles. */
export function runSyncOrAfterAgentHookBirthProof<T>(run: () => Promise<T>): Promise<T>
export function runSyncOrAfterAgentHookBirthProof<T>(run: () => T): T | Promise<T>
export function runSyncOrAfterAgentHookBirthProof<T>(run: () => T | Promise<T>): T | Promise<T> {
  const proof = demandPendingAgentHookBirthProof()
  return proof ? proof.then(run) : run()
}

export type BirthProofStore = {
  profileBornThisLoad: boolean
  updateSettings: (updates: { agentHookAdmission: AgentHookAdmission }) => unknown
}
type ReadableBirthProofStore = BirthProofStore & { getSettings?: () => unknown }
export type BirthProofAdoptOptions = { signal: AbortSignal; timeoutMs: number }
export type BirthProofOptions = {
  active?: boolean
  isServeMode?: boolean
  rootTrace?: OrcaRootTrace
  waitMs?: number
  isPackaged?: boolean
  appVersion?: string
  installId?: string | null
  adoptLoginShellHomes?: (options: BirthProofAdoptOptions) => Promise<AdoptResult>
  readFootprint?: (options: LocalAgentHookFootprintOptions) => Promise<FootprintResult>
}

function withinWait(
  run: (signal: AbortSignal) => Promise<BirthProofOutcome>,
  waitMs: number,
  onAbort: (abort: () => void) => void
): Promise<BirthProofOutcome> {
  if (waitMs <= 0) {
    return Promise.resolve('timeout')
  }
  return new Promise((resolve) => {
    const controller = new AbortController()
    const done = (result: BirthProofOutcome): void => {
      clearTimeout(timer)
      resolve(controller.signal.aborted ? 'timeout' : result)
    }
    const abort = (): void => {
      controller.abort()
      done('timeout')
    }
    onAbort(abort)
    const timer = setTimeout(abort, waitMs)
    void run(controller.signal).then(done, () => done('error'))
  })
}

async function readFootprintAfterLoginShellHomes(
  waitMs: number,
  signal: AbortSignal,
  options: BirthProofOptions
): Promise<BirthProofOutcome> {
  const startedAt = performance.now()
  if (options.adoptLoginShellHomes || !options.readFootprint) {
    const adoptOpts = { signal, timeoutMs: waitMs }
    const adopted = await (options.adoptLoginShellHomes
      ? options.adoptLoginShellHomes(adoptOpts)
      : import('./agent-home-login-shell').then((m) =>
          m.adoptLoginShellAgentHomesForBirthProof(process.env, adoptOpts)
        ))
    if (signal.aborted) {
      return 'timeout'
    }
    if (adopted !== 'adopted') {
      return adopted
    }
  }
  const remainingMs = waitMs - (performance.now() - startedAt)
  if (remainingMs <= 0 || signal.aborted) {
    return 'timeout'
  }
  const readOpts = { timeoutMs: Math.ceil(remainingMs) }
  const result = await (options.readFootprint
    ? options.readFootprint(readOpts)
    : import('./local-agent-hook-footprint').then((m) => m.readLocalAgentHookFootprint(readOpts)))
  return signal.aborted ? 'timeout' : result
}

/**
 * Null means this profile keeps installing by default and startup must not wait: it was saved before, or
 * something of Orca was already on this computer. Otherwise startup waits for the returned check, which
 * records the profile as new only when no agent config holds an Orca hook either.
 */
export function startAgentHookBirthProof(
  store: ReadableBirthProofStore,
  options: BirthProofOptions = {}
): Promise<void> | null {
  if (
    !(options.active ?? AGENT_HOOK_CONSENT_ACTIVE) ||
    (options.isServeMode ?? process.argv.includes('--serve')) ||
    !store.profileBornThisLoad ||
    isHostShuttingDown()
  ) {
    return null
  }
  const emit = (
    durationMs: number,
    detail: AgentHookProfileCheckedDetail,
    admission?: AgentHookAdmission,
    writeFailure?: { error: unknown }
  ): void => {
    if (observationDone || pendingObservation) {
      return
    }
    let settings: AgentHookConsentGlobalSettings | null = null
    if (detail.outcome === 'new' || writeFailure) {
      try {
        const parsed = store.getSettings ? parseAgentHookRoute(store.getSettings()) : null
        settings =
          detail.outcome === 'new' && admission && !parsed?.agentHookAdmission
            ? { ...parsed, agentHookAdmission: admission }
            : parsed
      } catch {}
    }
    publishObservation({ detail, durationMs, settings, ...(writeFailure && { writeFailure }) })
  }
  const rootTrace = options.rootTrace ?? orcaRootTraceAtEntry()
  if (rootTrace !== 'absent') {
    emit(
      0,
      rootTrace === 'present'
        ? { outcome: 'existing', reason: 'root_trace_present' }
        : { outcome: 'unknown', reason: 'root_trace_unknown' }
    )
    return null
  }
  const startedAt = performance.now()
  const waitMs = options.waitMs ?? FOOTPRINT_WAIT_MS
  const appEnv = hasAppEnvironment() ? getAppEnvironment() : null
  const isPackaged = options.isPackaged ?? appEnv?.isPackaged() ?? false
  // Unpackaged/dev builds always settle to control without loading or reading rollout flags.
  let rollout: BirthProofRolloutOutcome | null = isPackaged ? null : control('absent_flag')
  const rolloutWait: Promise<unknown> | null = isPackaged
    ? import('./agent-hook-birth-proof-rollout').then(
        async (m) => {
          resetLoadedRolloutForTests = m.resetBirthProofRolloutForTests
          rollout = await m.resolveBirthProofRollout(
            options,
            store.getSettings?.bind(store),
            appEnv?.getVersion()
          )
        },
        () => (rollout = control('failed'))
      )
    : null
  demandRequested = false
  let shuttingDown = false
  let cleanMs: number | null = null
  let abortFootprint: (() => void) | null = null
  const commit = (): void => {
    if (cleanMs === null) {
      return
    }
    const ms = cleanMs
    cleanMs = null
    const { admission, rolloutConfig } = rollout ?? control('timeout')
    try {
      store.updateSettings({ agentHookAdmission: admission })
      emit(ms, { outcome: 'new', reason: 'clean', rollout_config: rolloutConfig }, admission)
    } catch (error) {
      emit(ms, { outcome: 'unknown', reason: 'store_write_failed' }, undefined, { error })
      console.warn('[agent-hooks] new-profile check failed:', error)
    }
  }
  const unsubscribeShutdown = onHostShutdown(() => {
    shuttingDown = true
    abortFootprint?.()
    releaseRolloutWait?.()
    // Save any already-clean profile before the shutdown checkpoint without waking hook writers.
    commit()
  })
  cancelActiveForTests = () => {
    unsubscribeShutdown()
    abortFootprint?.()
    releaseRolloutWait?.()
  }
  const tracked = withinWait(
    (signal) => readFootprintAfterLoginShellHomes(waitMs, signal, options),
    waitMs,
    (abort) => (abortFootprint = abort)
  )
    .then(async (result) => {
      abortFootprint = null
      if (shuttingDown) {
        return new Promise<void>(() => {})
      }
      const durationMs = performance.now() - startedAt
      const footprint = result === 'absent' || result === 'present' ? result : 'unknown'
      // Reached only for a profile created by this launch with no Orca folder around it.
      console.log(`[agent-hooks] new-profile check: existing hooks ${footprint}`)
      if (result === 'absent') {
        cleanMs = durationMs
        if (!rollout && rolloutWait && !demandRequested && !shuttingDown) {
          const released = Promise.withResolvers<void>()
          releaseRolloutWait = released.resolve
          const race = Promise.race([rolloutWait, released.promise])
          await awaitWithinDeadline(race, startedAt + TOTAL_WAIT_MS, () => performance.now())
          releaseRolloutWait = null
        }
        return shuttingDown ? new Promise<void>(() => {}) : commit()
      }
      emit(
        durationMs,
        result === 'present'
          ? { outcome: 'existing', reason: 'footprint_present' }
          : { outcome: 'unknown', reason: result === 'unknown' ? 'footprint_unknown' : result }
      )
    })
    .catch((error: unknown) => console.warn('[agent-hooks] new-profile check failed:', error))
    .then(() => {
      unsubscribeShutdown()
      if (pendingProof === tracked) {
        pendingProof = cancelActiveForTests = null
      }
    })
  pendingProof = tracked
  return tracked
}

/** Saved profiles start their hook setup at once, as before; only a profile created by this launch waits. */
export const runAfterAgentHookBirthProof = (
  proof: Promise<void> | null,
  startHooks: () => void
): void => (proof ? void proof.then(startHooks) : startHooks())

let processProof: { proof: Promise<void> | null } | undefined

/** One check per process, started by whichever hook writer reaches it first. */
export const ensureAgentHookBirthProof = (store: ReadableBirthProofStore): Promise<void> | null =>
  (processProof ??= { proof: startAgentHookBirthProof(store) }).proof

export function _resetAgentHookBirthProofForTests(): void {
  cancelActiveForTests?.()
  cancelActiveForTests = releaseRolloutWait = pendingProof = observer = pendingObservation = null
  demandRequested = observationDone = false
  processProof = undefined
  resetLoadedRolloutForTests?.()
}
