import {
  AGENT_HOOK_BIRTH_ADMISSION,
  AGENT_HOOK_CONSENT_ACTIVE,
  type AgentHookAdmission
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { clampAgentHookTelemetryDurationMs } from '../../../shared/telemetry/agent-hook-consent-telemetry'
import type { LoginShellAgentHomeAdoptResult } from './agent-home-login-shell'
import {
  birthProofObservation,
  notifyBirthProofObserverSafely,
  publishBirthProofObservation,
  resetBirthProofObservationStateForTests,
  setAgentHookBirthProofObserver,
  type AgentHookBirthProofObservation,
  type AgentHookBirthProofObserver,
  type BirthProofCheckResult
} from './agent-hook-birth-proof-observation'
import type {
  LocalAgentHookFootprint,
  LocalAgentHookFootprintCheckResult,
  LocalAgentHookFootprintOptions
} from './local-agent-hook-footprint'
import { orcaRootTraceAtEntry, type OrcaRootTrace } from './orca-root-trace'

export {
  setAgentHookBirthProofObserver,
  type AgentHookBirthProofObservation,
  type AgentHookBirthProofObserver
}

const FOOTPRINT_WAIT_MS = 2_000
const TIMEOUT_RESULT: BirthProofCheckResult = { footprint: 'unknown', cause: 'timeout' }

let pendingProof: Promise<void> | null = null

/** Set only while a profile created by this launch is still being checked; a hook writer waits for it. */
export function pendingAgentHookBirthProof(): Promise<void> | null {
  return pendingProof
}

/** Resolves `ready` directly when no check is pending, or waits for both. */
export function joinPendingAgentHookBirthProof(ready: Promise<unknown>): Promise<unknown> {
  return pendingProof ? Promise.all([ready, pendingProof]) : ready
}

/** Runs `run` synchronously when no check is pending, or after the check settles. */
export function runSyncOrAfterAgentHookBirthProof<T>(run: () => Promise<T>): Promise<T>
export function runSyncOrAfterAgentHookBirthProof<T>(run: () => T): T | Promise<T>
export function runSyncOrAfterAgentHookBirthProof<T>(run: () => T | Promise<T>): T | Promise<T> {
  const proof = pendingProof
  return proof ? proof.then(run) : run()
}

function trackAgentHookBirthProof(proof: Promise<void>): Promise<void> {
  // Never rejects: hook setup waits on this, and a failed record must leave it on the default route.
  const tracked = proof
    .catch((error: unknown) => console.warn('[agent-hooks] new-profile check failed:', error))
    .then(() => {
      if (pendingProof === tracked) {
        pendingProof = null
      }
    })
  pendingProof = tracked
  return tracked
}

export type BirthProofStore = {
  profileBornThisLoad: boolean
  updateSettings: (updates: { agentHookAdmission: AgentHookAdmission }) => unknown
}

export type BirthProofAdoptOptions = {
  signal: AbortSignal
  timeoutMs: number
}

export type BirthProofOptions = {
  active?: boolean
  isServeMode?: boolean
  rootTrace?: OrcaRootTrace
  waitMs?: number
  adoptLoginShellHomes?: (
    options: BirthProofAdoptOptions
  ) => Promise<boolean | LoginShellAgentHomeAdoptResult>
  readFootprint?: (
    options: LocalAgentHookFootprintOptions
  ) => Promise<LocalAgentHookFootprint | LocalAgentHookFootprintCheckResult>
  onObservation?: AgentHookBirthProofObserver
}

async function adoptLoginShellHomesDefault(
  options: BirthProofAdoptOptions
): Promise<LoginShellAgentHomeAdoptResult> {
  const { adoptLoginShellAgentHomesForBirthProofWithCause } =
    await import('./agent-home-login-shell')
  return adoptLoginShellAgentHomesForBirthProofWithCause(process.env, options)
}

async function readLocalFootprintDefault(
  options: LocalAgentHookFootprintOptions
): Promise<LocalAgentHookFootprintCheckResult> {
  const { readLocalAgentHookFootprintWithCause } = await import('./local-agent-hook-footprint')
  return readLocalAgentHookFootprintWithCause(options)
}

function normalizeFootprint(
  result: LocalAgentHookFootprint | LocalAgentHookFootprintCheckResult
): BirthProofCheckResult {
  if (typeof result !== 'string') {
    return result
  }
  return result === 'absent'
    ? { footprint: 'absent', cause: 'clean' }
    : result === 'present'
      ? { footprint: 'present', cause: 'footprint_present' }
      : { footprint: 'unknown', cause: 'footprint_unknown' }
}

function withinWait(
  run: (signal: AbortSignal) => Promise<BirthProofCheckResult>,
  waitMs: number
): Promise<BirthProofCheckResult> {
  if (waitMs <= 0) {
    return Promise.resolve(TIMEOUT_RESULT)
  }
  return new Promise((resolve) => {
    const controller = new AbortController()
    let settled = false
    const finish = (result: BirthProofCheckResult): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      resolve(result)
    }
    const timer = setTimeout(() => {
      controller.abort()
      finish(TIMEOUT_RESULT)
    }, waitMs)
    void run(controller.signal).then(
      (result) => finish(controller.signal.aborted ? TIMEOUT_RESULT : result),
      () =>
        finish(
          controller.signal.aborted ? TIMEOUT_RESULT : { footprint: 'unknown', cause: 'error' }
        )
    )
  })
}

async function readFootprintAfterLoginShellHomes(
  waitMs: number,
  signal: AbortSignal,
  adoptHomes: BirthProofOptions['adoptLoginShellHomes'],
  readFootprint: NonNullable<BirthProofOptions['readFootprint']>
): Promise<BirthProofCheckResult> {
  const startedAt = performance.now()
  if (adoptHomes) {
    try {
      const adopted = await adoptHomes({ signal, timeoutMs: waitMs })
      if (signal.aborted || adopted === 'timeout') {
        return TIMEOUT_RESULT
      }
      if (adopted === false || adopted === 'home_unknown') {
        return { footprint: 'unknown', cause: 'home_unknown' }
      }
    } catch {
      return signal.aborted ? TIMEOUT_RESULT : { footprint: 'unknown', cause: 'error' }
    }
  }
  const remainingMs = waitMs - (performance.now() - startedAt)
  if (remainingMs <= 0 || signal.aborted) {
    return TIMEOUT_RESULT
  }
  try {
    const result = await readFootprint({ timeoutMs: Math.ceil(remainingMs), signal })
    return signal.aborted ? TIMEOUT_RESULT : normalizeFootprint(result)
  } catch {
    return signal.aborted ? TIMEOUT_RESULT : { footprint: 'unknown', cause: 'error' }
  }
}

/**
 * Null means this profile keeps installing by default and startup must not wait: it was saved before, or
 * something of Orca was already on this computer. Otherwise startup waits for the returned check, which
 * records the profile as new only when no agent config holds an Orca hook either.
 */
export function startAgentHookBirthProof(
  store: BirthProofStore,
  options: BirthProofOptions = {}
): Promise<void> | null {
  const active = options.active ?? AGENT_HOOK_CONSENT_ACTIVE
  if (
    !active ||
    (options.isServeMode ?? process.argv.includes('--serve')) ||
    !store.profileBornThisLoad
  ) {
    return null
  }
  let reported = false
  const emit = (observation: AgentHookBirthProofObservation): void => {
    if (reported) {
      return
    }
    reported = true
    if (options.onObservation) {
      notifyBirthProofObserverSafely(options.onObservation, observation)
    } else {
      publishBirthProofObservation(observation)
    }
  }
  const rootTrace = options.rootTrace ?? orcaRootTraceAtEntry()
  if (rootTrace !== 'absent') {
    emit(
      birthProofObservation(
        rootTrace === 'present'
          ? { outcome: 'existing', reason: 'root_trace_present' }
          : { outcome: 'unknown', reason: 'root_trace_unknown' },
        0,
        active
      )
    )
    return null
  }
  const startedAt = performance.now()
  const waitMs = options.waitMs ?? FOOTPRINT_WAIT_MS
  const adoptHomes =
    options.adoptLoginShellHomes ??
    (options.readFootprint ? undefined : adoptLoginShellHomesDefault)
  const readFootprint = options.readFootprint ?? readLocalFootprintDefault
  return trackAgentHookBirthProof(
    withinWait(
      (signal) => readFootprintAfterLoginShellHomes(waitMs, signal, adoptHomes, readFootprint),
      waitMs
    ).then((result) => {
      const durationMs = clampAgentHookTelemetryDurationMs(performance.now() - startedAt)
      // Reached only for a profile created by this launch with no Orca folder around it.
      console.log(`[agent-hooks] new-profile check: existing hooks ${result.footprint}`)
      if (result.footprint === 'absent') {
        try {
          store.updateSettings({ agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION })
        } catch (error) {
          emit(
            birthProofObservation(
              { outcome: 'unknown', reason: 'store_write_failed' },
              durationMs,
              active,
              error
            )
          )
          throw error
        }
        emit(birthProofObservation({ outcome: 'new', reason: 'clean' }, durationMs, active))
        return
      }
      emit(
        birthProofObservation(
          result.footprint === 'present'
            ? { outcome: 'existing', reason: 'footprint_present' }
            : { outcome: 'unknown', reason: result.cause },
          durationMs,
          active
        )
      )
    })
  )
}

/** Saved profiles start their hook setup at once, as before; only a profile created by this launch waits. */
export function runAfterAgentHookBirthProof(
  proof: Promise<void> | null,
  startHooks: () => void
): void {
  if (proof) {
    void proof.then(startHooks)
  } else {
    startHooks()
  }
}

let processProof: { proof: Promise<void> | null } | undefined

/** One check per process, started by whichever hook writer reaches it first. */
export function ensureAgentHookBirthProof(store: BirthProofStore): Promise<void> | null {
  processProof ??= { proof: startAgentHookBirthProof(store) }
  return processProof.proof
}

export function _resetAgentHookBirthProofForTests(): void {
  pendingProof = null
  processProof = undefined
  resetBirthProofObservationStateForTests()
}
