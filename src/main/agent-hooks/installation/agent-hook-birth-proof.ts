import {
  AGENT_HOOK_BIRTH_ADMISSION,
  AGENT_HOOK_CONSENT_ACTIVE,
  parseAgentHookRoute,
  type AgentHookAdmission,
  type AgentHookConsentGlobalSettings
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type { AgentHookProfileCheckedDetail } from '../../../shared/telemetry/schemas/telemetry-agent-hook-consent-schemas'
import type { LoginShellAgentHomeAdoptResult as AdoptResult } from './agent-home-login-shell'
import type {
  LocalAgentHookFootprintOptions,
  LocalAgentHookFootprintResult as FootprintResult
} from './local-agent-hook-footprint'
import { orcaRootTraceAtEntry, type OrcaRootTrace } from './orca-root-trace'

const FOOTPRINT_WAIT_MS = 2_000

export type AgentHookBirthProofObservation = {
  detail: AgentHookProfileCheckedDetail
  durationMs: number
  settings: AgentHookConsentGlobalSettings | null
  writeFailure?: { error: unknown }
}
export type AgentHookBirthProofObserver = (observation: AgentHookBirthProofObservation) => void
type BirthProofOutcome = FootprintResult | 'home_unknown'

let pendingProof: Promise<void> | null = null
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
  updateSettings: (
    updates: { agentHookAdmission: AgentHookAdmission },
    options: { notifyListeners: true }
  ) => unknown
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
  adoptLoginShellHomes?: (options: BirthProofAdoptOptions) => Promise<AdoptResult>
  readFootprint?: (options: LocalAgentHookFootprintOptions) => Promise<FootprintResult>
}

async function adoptLoginShellHomesDefault(options: BirthProofAdoptOptions): Promise<AdoptResult> {
  const { adoptLoginShellAgentHomesForBirthProof } = await import('./agent-home-login-shell')
  return adoptLoginShellAgentHomesForBirthProof(process.env, options)
}

async function readLocalFootprintDefault(
  options: LocalAgentHookFootprintOptions
): Promise<FootprintResult> {
  const { readLocalAgentHookFootprint } = await import('./local-agent-hook-footprint')
  return readLocalAgentHookFootprint(options)
}

function withinWait(
  run: (signal: AbortSignal) => Promise<BirthProofOutcome>,
  waitMs: number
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
    const timer = setTimeout(() => {
      controller.abort()
      resolve('timeout')
    }, waitMs)
    void run(controller.signal).then(done, () => done('error'))
  })
}

async function readFootprintAfterLoginShellHomes(
  waitMs: number,
  signal: AbortSignal,
  adoptHomes: BirthProofOptions['adoptLoginShellHomes'],
  readFootprint: NonNullable<BirthProofOptions['readFootprint']>
): Promise<BirthProofOutcome> {
  const startedAt = performance.now()
  if (adoptHomes) {
    const adopted = await adoptHomes({ signal, timeoutMs: waitMs })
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
  const result = await readFootprint({ timeoutMs: Math.ceil(remainingMs) })
  return signal.aborted ? 'timeout' : result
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
  if (
    !(options.active ?? AGENT_HOOK_CONSENT_ACTIVE) ||
    (options.isServeMode ?? process.argv.includes('--serve')) ||
    !store.profileBornThisLoad
  ) {
    return null
  }
  const emit = (
    durationMs: number,
    detail: AgentHookProfileCheckedDetail,
    writeFailure?: { error: unknown }
  ): void => {
    if (observationDone || pendingObservation) {
      return
    }
    let settings: AgentHookConsentGlobalSettings | null = null
    if (detail.outcome === 'new' || writeFailure) {
      const getSettings: unknown = Reflect.get(store, 'getSettings')
      if (typeof getSettings !== 'function') {
        settings =
          detail.outcome === 'new' ? { agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION } : null
      } else {
        try {
          settings = parseAgentHookRoute(Reflect.apply(getSettings, store, []))
        } catch {}
      }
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
  const adoptHomes =
    options.adoptLoginShellHomes ??
    (options.readFootprint ? undefined : adoptLoginShellHomesDefault)
  const readFootprint = options.readFootprint ?? readLocalFootprintDefault
  return trackAgentHookBirthProof(
    withinWait(
      (signal) => readFootprintAfterLoginShellHomes(waitMs, signal, adoptHomes, readFootprint),
      waitMs
    ).then((result) => {
      const durationMs = performance.now() - startedAt
      const footprint = result === 'absent' || result === 'present' ? result : 'unknown'
      // Reached only for a profile created by this launch with no Orca folder around it.
      console.log(`[agent-hooks] new-profile check: existing hooks ${footprint}`)
      if (result === 'absent') {
        try {
          // Notify so the renderer can mount the hooks question without a reload.
          store.updateSettings(
            { agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION },
            { notifyListeners: true }
          )
        } catch (error) {
          emit(durationMs, { outcome: 'unknown', reason: 'store_write_failed' }, { error })
          throw error
        }
        emit(durationMs, { outcome: 'new', reason: 'clean' })
        return
      }
      emit(
        durationMs,
        result === 'present'
          ? { outcome: 'existing', reason: 'footprint_present' }
          : { outcome: 'unknown', reason: result === 'unknown' ? 'footprint_unknown' : result }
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
  observer = null
  pendingObservation = null
  observationDone = false
}
