import {
  AGENT_HOOK_CONSENT_ACTIVE,
  parseAgentHookRoute,
  type AgentHookAdmission,
  type AgentHookConsentGlobalSettings
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type { AgentHookProfileCheckedDetail } from '../../../shared/telemetry/schemas/telemetry-agent-hook-consent-schemas'
import type { LoginShellAgentHomeAdoptResult as AdoptResult } from './agent-home-login-shell'
import {
  clearActiveAgentHookBirthProof,
  joinPendingAgentHookBirthProof,
  pendingAgentHookBirthProof,
  pendingAgentHookBirthProofForLaunch,
  resetPendingAgentHookBirthProofForTests,
  runAfterAgentHookBirthProof,
  runSyncOrAfterAgentHookBirthProof,
  setActiveAgentHookBirthProof,
  startBirthProofRollout,
  type ActiveAgentHookBirthProof,
  type BirthProofRolloutOptions
} from './agent-hook-birth-proof-pending'
import type {
  LocalAgentHookFootprintOptions,
  LocalAgentHookFootprintResult as FootprintResult
} from './local-agent-hook-footprint'
import { orcaRootTraceAtEntry, type OrcaRootTrace } from './orca-root-trace'

export {
  joinPendingAgentHookBirthProof,
  pendingAgentHookBirthProof,
  pendingAgentHookBirthProofForLaunch,
  runAfterAgentHookBirthProof,
  runSyncOrAfterAgentHookBirthProof
}

const FOOTPRINT_WAIT_MS = 2_000
const TOTAL_WAIT_MS = 2_500

export type AgentHookBirthProofObservation = {
  detail: AgentHookProfileCheckedDetail
  durationMs: number
  settings: AgentHookConsentGlobalSettings | null
  writeFailure?: { error: unknown }
}
export type AgentHookBirthProofObserver = (observation: AgentHookBirthProofObservation) => void
type BirthProofOutcome = FootprintResult | 'home_unknown'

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

export type BirthProofStore = {
  profileBornThisLoad: boolean
  updateSettings: (updates: { agentHookAdmission: AgentHookAdmission }) => unknown
}

export type BirthProofAdoptOptions = {
  signal: AbortSignal
  timeoutMs: number
}

export type BirthProofOptions = BirthProofRolloutOptions & {
  active?: boolean
  isServeMode?: boolean
  rootTrace?: OrcaRootTrace
  waitMs?: number
  totalWaitMs?: number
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
    settledAdmission?: AgentHookAdmission,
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
          detail.outcome === 'new' && settledAdmission
            ? { agentHookAdmission: settledAdmission }
            : null
      } else {
        try {
          const parsed = parseAgentHookRoute(Reflect.apply(getSettings, store, []))
          settings =
            detail.outcome === 'new' && settledAdmission && !parsed.agentHookAdmission
              ? { ...parsed, agentHookAdmission: settledAdmission }
              : parsed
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
  const totalWaitMs =
    options.totalWaitMs ??
    (options.waitMs !== undefined
      ? options.waitMs + (TOTAL_WAIT_MS - FOOTPRINT_WAIT_MS)
      : TOTAL_WAIT_MS)
  const settleRollout = startBirthProofRollout(store, options)
  const adoptHomes =
    options.adoptLoginShellHomes ??
    (options.readFootprint ? undefined : adoptLoginShellHomesDefault)
  const readFootprint = options.readFootprint ?? readLocalFootprintDefault
  const current: ActiveAgentHookBirthProof = {
    promise: Promise.resolve(),
    launchRequested: false,
    releaseRolloutWait: null
  }
  const rawProof = withinWait(
    (signal) => readFootprintAfterLoginShellHomes(waitMs, signal, adoptHomes, readFootprint),
    waitMs
  ).then(async (result) => {
    const durationMs = performance.now() - startedAt
    const footprint = result === 'absent' || result === 'present' ? result : 'unknown'
    // Reached only for a profile created by this launch with no Orca folder around it.
    console.log(`[agent-hooks] new-profile check: existing hooks ${footprint}`)
    if (result !== 'absent') {
      emit(
        durationMs,
        result === 'present'
          ? { outcome: 'existing', reason: 'footprint_present' }
          : { outcome: 'unknown', reason: result === 'unknown' ? 'footprint_unknown' : result }
      )
      return
    }
    const { admission, rolloutConfig } = await settleRollout(
      current,
      totalWaitMs - (performance.now() - startedAt)
    )
    try {
      store.updateSettings({ agentHookAdmission: admission })
    } catch (error) {
      emit(durationMs, { outcome: 'unknown', reason: 'store_write_failed' }, undefined, { error })
      throw error
    }
    emit(durationMs, { outcome: 'new', reason: 'clean', rollout_config: rolloutConfig }, admission)
  })
  // Never rejects: hook setup waits on this, and a failed record must leave it on the default route.
  current.promise = rawProof
    .catch((error: unknown) => console.warn('[agent-hooks] new-profile check failed:', error))
    .then(() => clearActiveAgentHookBirthProof(current))
  setActiveAgentHookBirthProof(current)
  return current.promise
}

let processProof: { proof: Promise<void> | null } | undefined

/** One check per process, started by whichever hook writer reaches it first. */
export function ensureAgentHookBirthProof(store: BirthProofStore): Promise<void> | null {
  processProof ??= { proof: startAgentHookBirthProof(store) }
  return processProof.proof
}

export function _resetAgentHookBirthProofForTests(): void {
  resetPendingAgentHookBirthProofForTests()
  processProof = undefined
  observer = null
  pendingObservation = null
  observationDone = false
}
