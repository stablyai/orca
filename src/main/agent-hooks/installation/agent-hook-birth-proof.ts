import {
  AGENT_HOOK_WRITE_TARGETS,
  AGENT_HOOK_BIRTH_ADMISSION,
  readAgentHookAdmissionPhase,
  type AgentHookAdmission
} from '#shared/agent-hook-listener/configuration/agent-hook-consent'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { OnboardingState } from '#shared/onboarding/onboarding-state-types'
import { isHostShuttingDown } from '../../host/host-shutdown-state'
import { quitTeardownStartGate } from '../../host/quit-teardown-start-gate'
import type {
  LocalAgentHookFootprint,
  LocalAgentHookFootprintOptions
} from './local-agent-hook-footprint'
import { orcaRootTraceAtEntry, type OrcaRootTrace } from './orca-root-trace'
import { reportAgentHookFailure } from './agent-hook-failure-sink'

export type AgentHookBirthCheckResult =
  | { check: 'new'; check_reason: 'clean' }
  | { check: 'existing'; check_reason: 'orca_trace' | 'hooks_found' }
  | { check: 'unknown'; check_reason: 'unreadable' | 'timeout' | 'trace_unknown' }

export const completedHookSetup = new WeakSet<object>()
const birthCheckResults = new WeakMap<object, AgentHookBirthCheckResult>()
export const agentHookBirthCheckResult = (store: object): AgentHookBirthCheckResult | undefined =>
  birthCheckResults.get(store)

// Only a first launch pays this, and those are often busy.
const FOOTPRINT_WAIT_MS = 5_000

let pendingProof: Promise<void> | null = null
let decisionRetry: ReturnType<typeof setTimeout> | undefined

export const pendingAgentHookBirthProof = (): Promise<void> | null => pendingProof

export function isHookStartupQuitting(store?: Pick<BirthProofStore, 'isWritesFrozen'>): boolean {
  return Boolean(
    isHostShuttingDown() || quitTeardownStartGate.hasStarted() || store?.isWritesFrozen?.()
  )
}

function trackAgentHookBirthProof(proof: Promise<void>): Promise<void> {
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

type AdmissionSettings = Partial<Pick<GlobalSettings, 'agentHookAdmission' | 'agentDefaultSurface'>>
type AdmissionPatch = { agentHookAdmission: AgentHookAdmission; agentStatusHooksEnabled: boolean }
export type BirthProofStore = {
  profileBornThisLoad: boolean
  isWritesFrozen?: () => boolean
  getSettings?: () => AdmissionSettings
  parts?: { preferences?: { getOnboarding?: () => Pick<OnboardingState, 'closedAt'> } }
  updateSettings?: (updates: AdmissionPatch) => unknown
  updateSettingsAndFlush: (
    updates: AdmissionPatch,
    options?: {
      shouldUpdate?: (current: AdmissionSettings) => boolean
      notifyListeners?: boolean
      onCommitted?: () => void
    }
  ) => Promise<unknown>
}

export function loadAgentHookEdit(
  store: { getSettings: () => AdmissionSettings },
  edit: { agentStatusHooksEnabled?: boolean },
  proof: Promise<void> | null
) {
  const load = () =>
    store.getSettings().agentHookAdmission?.version === 3
      ? import('./agent-hook-settings-transition')
      : null
  if (proof && typeof edit.agentStatusHooksEnabled === 'boolean') {
    return proof.then(load)
  }
  return editsAgentHooks(edit) ? load() : null
}

export function editsAgentHooks(edit: object): boolean {
  return (
    'agentStatusHooksEnabled' in edit ||
    'disabledTuiAgents' in edit ||
    'nativeChatProviders' in edit ||
    'agentDefaultSurface' in edit
  )
}

function setupClosed(store: BirthProofStore): boolean {
  const state = store.parts?.preferences?.getOnboarding?.()
  return state?.closedAt != null
}

const waiting: AdmissionPatch = {
  agentStatusHooksEnabled: false,
  agentHookAdmission: { ...AGENT_HOOK_BIRTH_ADMISSION, autoOff: true }
}

async function commitAdmission(store: BirthProofStore, birth = false, attempt = 1): Promise<void> {
  const patch = { ...waiting }
  const barrier = pendingProof
  let decided = false
  const clean = agentHookBirthCheckResult(store)?.check === 'new'
  try {
    await store.updateSettingsAndFlush(patch, {
      notifyListeners: true,
      shouldUpdate: (current) => {
        if (
          isHookStartupQuitting(store) ||
          (birth
            ? current.agentHookAdmission !== undefined
            : readAgentHookAdmissionPhase(current) !== 'waiting')
        ) {
          return false
        }
        decided = setupClosed(store)
        if (decided) {
          const cli = current.agentDefaultSurface !== 'chat'
          patch.agentStatusHooksEnabled = cli
          patch.agentHookAdmission = cli
            ? { version: 3, phase: clean ? 'awaiting_launch' : 'settled' }
            : { version: 3, phase: 'settled', autoOff: true }
        }
        return birth || decided
      },
      // Listeners must see the committed decision without the tentative-write hold.
      onCommitted: () => {
        if (decided) {
          completedHookSetup.add(store)
        }
        if (pendingProof === barrier) {
          pendingProof = null
        }
      }
    })
  } catch (error) {
    // A failed first write must not expose the legacy default to startup owners.
    if (birth && !store.getSettings?.().agentHookAdmission && !isHookStartupQuitting(store)) {
      store.updateSettings?.(waiting)
    }
    if (attempt < 5 && canAdvance(store)) {
      decisionRetry = setTimeout(
        () => {
          decisionRetry = undefined
          void advanceAgentHookAdmission(store, attempt + 1)
        },
        1000 * 2 ** (attempt - 1)
      )
      decisionRetry.unref()
    }
    if (attempt === 1 && !isHookStartupQuitting(store)) {
      reportAgentHookFailure('save', 'none', error)
    }
    throw error
  }
  if (decided && !clean && !patch.agentStatusHooksEnabled && !isHookStartupQuitting(store)) {
    const { removeManagedAgentHooks } = await import('./managed-agent-hook-controls')
    const launchSettings = store.getSettings?.()
    if (
      launchSettings?.agentHookAdmission?.version === 3 &&
      launchSettings.agentHookAdmission.autoOff
    ) {
      await removeManagedAgentHooks({
        agents: AGENT_HOOK_WRITE_TARGETS.filter((agent) => agent !== 'hermes'),
        launchSettings
      })
    }
  }
  if (birth && !decided && setupClosed(store)) {
    await advanceAgentHookAdmission(store)
  }
}

function canAdvance(store: BirthProofStore): boolean {
  return (
    readAgentHookAdmissionPhase(store.getSettings?.()) === 'waiting' &&
    setupClosed(store) &&
    !isHookStartupQuitting(store)
  )
}

export function advanceAgentHookAdmission(
  store: BirthProofStore,
  attempt = 1
): Promise<void> | null {
  if (pendingProof || !canAdvance(store)) {
    return null
  }
  clearTimeout(decisionRetry)
  decisionRetry = undefined
  return trackAgentHookBirthProof(
    Promise.resolve().then(() => commitAdmission(store, false, attempt))
  )
}

export type BirthProofOptions = {
  active?: boolean
  isServeMode?: boolean
  rootTrace?: OrcaRootTrace
  waitMs?: number
  readFootprint?: (options: LocalAgentHookFootprintOptions) => Promise<LocalAgentHookFootprint>
}

async function checkFootprint({
  readFootprint,
  waitMs = FOOTPRINT_WAIT_MS
}: BirthProofOptions): Promise<{ footprint: LocalAgentHookFootprint; timedOut: boolean }> {
  if (waitMs <= 0) {
    return { footprint: 'unknown', timedOut: true }
  }
  const deadline = performance.now() + waitMs
  let timedOut = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<'unknown'>((resolve) => {
    timer = setTimeout(() => {
      timedOut = true
      resolve('unknown')
    }, waitMs)
  })
  const scan = async () => {
    const read =
      readFootprint ?? (await import('./local-agent-hook-footprint')).readLocalAgentHookFootprint
    return read({
      timeoutMs: deadline - performance.now(),
      onTimeout: () => {
        timedOut = true
      }
    })
  }
  try {
    const result = await Promise.race([scan(), timeout])
    if (timedOut || performance.now() >= deadline) {
      return { footprint: 'unknown', timedOut: true }
    }
    return { footprint: result, timedOut: false }
  } catch {
    return { footprint: 'unknown', timedOut }
  } finally {
    clearTimeout(timer)
  }
}

export function startAgentHookBirthProof(
  store: BirthProofStore,
  options: BirthProofOptions = {}
): Promise<void> | null {
  const phase = readAgentHookAdmissionPhase(store.getSettings?.())
  const resumed = phase === 'waiting'
  if (
    (phase && !resumed) ||
    options.active === false ||
    (options.isServeMode ?? process.argv.includes('--serve')) ||
    (!resumed && !store.profileBornThisLoad)
  ) {
    return null
  }
  const rootTrace = options.rootTrace ?? orcaRootTraceAtEntry()
  if (!resumed && rootTrace !== 'absent') {
    birthCheckResults.set(
      store,
      rootTrace === 'present'
        ? { check: 'existing', check_reason: 'orca_trace' }
        : { check: 'unknown', check_reason: 'trace_unknown' }
    )
    return trackAgentHookBirthProof(Promise.resolve().then(() => commitAdmission(store, true)))
  }
  return trackAgentHookBirthProof(
    checkFootprint(options).then(async ({ footprint, timedOut }) => {
      console.log(`[agent-hooks] new-profile check: existing hooks ${footprint}`)
      if (isHookStartupQuitting(store)) {
        return
      }
      birthCheckResults.set(
        store,
        footprint === 'absent'
          ? { check: 'new', check_reason: 'clean' }
          : footprint === 'present'
            ? { check: 'existing', check_reason: 'hooks_found' }
            : { check: 'unknown', check_reason: timedOut ? 'timeout' : 'unreadable' }
      )
      await commitAdmission(store, !resumed)
    })
  )
}

export const runAfterAgentHookBirthProof = (
  proof: Promise<void> | null,
  startHooks: () => void
): void => {
  if (proof) {
    void proof.then(startHooks)
  } else {
    startHooks()
  }
}

let processProof: { proof: Promise<void> | null } | undefined
export const ensureAgentHookBirthProof = (store: BirthProofStore): Promise<void> | null =>
  (processProof ??= { proof: startAgentHookBirthProof(store) }).proof
