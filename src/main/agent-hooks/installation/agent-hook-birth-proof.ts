import {
  AGENT_HOOK_BIRTH_ADMISSION,
  AGENT_HOOK_CONSENT_ACTIVE,
  readAgentHookAdmissionPhase,
  type AgentHookAdmission
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { isTuiAgentEnabled } from '../../../shared/agent-launch/catalog/tui-agent-selection'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { OnboardingState } from '../../../shared/onboarding/onboarding-state-types'
import { isHostShuttingDown } from '../../startup/quit/host-shutdown-state'
import { quitTeardownStartGate } from '../../startup/quit/quit-teardown-start-gate'
import type {
  LocalAgentHookFootprint,
  LocalAgentHookFootprintOptions
} from './local-agent-hook-footprint'
import { orcaRootTraceAtEntry, type OrcaRootTrace } from './orca-root-trace'

const FOOTPRINT_WAIT_MS = 2_000

let pendingProof: Promise<void> | null = null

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

type AdmissionSettings = Partial<
  Pick<
    GlobalSettings,
    'agentHookAdmission' | 'agentDefaultSurface' | 'agentCmdOverrides' | 'disabledTuiAgents'
  >
>
type AdmissionPatch = { agentHookAdmission: AgentHookAdmission; agentStatusHooksEnabled: boolean }
export type BirthProofStore = {
  profileBornThisLoad: boolean
  isWritesFrozen?: () => boolean
  getSettings?: () => AdmissionSettings
  getOnboarding?: () => Pick<OnboardingState, 'lastCompletedStep' | 'closedAt'>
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

export function editsAgentHooks(edit: object): boolean {
  return (
    'agentStatusHooksEnabled' in edit ||
    'disabledTuiAgents' in edit ||
    'nativeChatProviders' in edit ||
    'agentDefaultSurface' in edit
  )
}

function reachedMilestone(store: BirthProofStore): boolean {
  const state = store.getOnboarding?.()
  return !!state && (state.lastCompletedStep >= 1 || state.closedAt !== null)
}

const waiting: AdmissionPatch = {
  agentStatusHooksEnabled: false,
  agentHookAdmission: { ...AGENT_HOOK_BIRTH_ADMISSION, autoOff: true }
}

// Hermes Chat tools also need the plugin to identify their session.
async function installedChatHooks(settings: AdmissionSettings | undefined) {
  if (settings?.agentDefaultSurface !== 'chat') {
    return []
  }
  const { detectLocalTuiAgentCliPresence } = await import('./local-agent-cli-presence')
  const agents = ['hermes'] as const
  const presence = await detectLocalTuiAgentCliPresence(agents, settings, {
    shouldHydrateShellPath: getAppEnvironment().isPackaged()
  }).catch(() => null)
  return agents.filter((agent) => presence?.[agent]?.state === 'found')
}

async function commitAdmission(store: BirthProofStore, birth: boolean): Promise<void> {
  const patch = { ...waiting }
  const barrier = pendingProof
  let decided = false
  try {
    const ready = reachedMilestone(store)
    const chatHooks = ready ? await installedChatHooks(store.getSettings?.()) : []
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
        decided = ready && reachedMilestone(store)
        if (decided) {
          const cli = current.agentDefaultSurface !== 'chat'
          const selectedHookIds = cli
            ? undefined
            : chatHooks.filter((agent) => isTuiAgentEnabled(agent, current.disabledTuiAgents))
          patch.agentStatusHooksEnabled = !selectedHookIds || selectedHookIds.length > 0
          patch.agentHookAdmission = patch.agentStatusHooksEnabled
            ? { version: 3, phase: 'awaiting_launch', selectedHookIds }
            : { version: 3, phase: 'settled', autoOff: true }
        }
        return birth || decided
      },
      // Listeners must see the committed decision without the tentative-write hold.
      onCommitted: () => {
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
    throw error
  }
  if (birth && !decided && reachedMilestone(store)) {
    await advanceAgentHookAdmission(store)
  }
}

export function advanceAgentHookAdmission(store: BirthProofStore): Promise<void> | null {
  if (
    pendingProof ||
    readAgentHookAdmissionPhase(store.getSettings?.()) !== 'waiting' ||
    !reachedMilestone(store) ||
    isHookStartupQuitting(store)
  ) {
    return null
  }
  return trackAgentHookBirthProof(Promise.resolve().then(() => commitAdmission(store, false)))
}

export type BirthProofAdoptOptions = { signal: AbortSignal; timeoutMs: number }

export type BirthProofOptions = {
  active?: boolean
  isServeMode?: boolean
  rootTrace?: OrcaRootTrace
  waitMs?: number
  adoptLoginShellHomes?: (options: BirthProofAdoptOptions) => Promise<boolean>
  readFootprint?: (options: LocalAgentHookFootprintOptions) => Promise<LocalAgentHookFootprint>
}

function withinWait(
  run: (signal: AbortSignal, deadline: number) => Promise<LocalAgentHookFootprint>,
  waitMs: number
): Promise<LocalAgentHookFootprint> {
  const deadline = performance.now() + waitMs
  if (waitMs <= 0) {
    return Promise.resolve('unknown')
  }
  return new Promise((resolve) => {
    const controller = new AbortController()
    const timer = setTimeout(() => {
      controller.abort()
      resolve('unknown')
    }, waitMs)
    void run(controller.signal, deadline)
      .catch((): LocalAgentHookFootprint => 'unknown')
      .then((footprint) => {
        clearTimeout(timer)
        resolve(controller.signal.aborted || performance.now() >= deadline ? 'unknown' : footprint)
      })
  })
}

async function readFootprintAfterLoginShellHomes(
  deadline: number,
  signal: AbortSignal,
  adoptHomes: ((options: BirthProofAdoptOptions) => Promise<boolean>) | undefined,
  readFootprint: (options: LocalAgentHookFootprintOptions) => Promise<LocalAgentHookFootprint>
): Promise<LocalAgentHookFootprint> {
  if (adoptHomes) {
    const adopted = await adoptHomes({
      signal,
      timeoutMs: Math.max(0, deadline - performance.now())
    })
    if (!adopted || signal.aborted) {
      return 'unknown'
    }
  }
  const remainingMs = deadline - performance.now()
  if (remainingMs <= 0 || signal.aborted) {
    return 'unknown'
  }
  return readFootprint({ timeoutMs: remainingMs })
}

export function startAgentHookBirthProof(
  store: BirthProofStore,
  options: BirthProofOptions = {}
): Promise<void> | null {
  if (store.getSettings?.().agentHookAdmission?.version === 3) {
    return advanceAgentHookAdmission(store)
  }
  if (
    !(options.active ?? AGENT_HOOK_CONSENT_ACTIVE) ||
    (options.isServeMode ?? process.argv.includes('--serve')) ||
    !store.profileBornThisLoad ||
    (options.rootTrace ?? orcaRootTraceAtEntry()) !== 'absent'
  ) {
    return null
  }
  const waitMs = options.waitMs ?? FOOTPRINT_WAIT_MS
  const adoptHomes =
    options.adoptLoginShellHomes ??
    (options.readFootprint
      ? undefined
      : async (adoptOptions: BirthProofAdoptOptions) =>
          (await import('./agent-home-login-shell')).adoptLoginShellAgentHomesForBirthProof(
            process.env,
            adoptOptions
          ))
  const readFootprint =
    options.readFootprint ??
    (async (footprintOptions: LocalAgentHookFootprintOptions) =>
      (await import('./local-agent-hook-footprint')).readLocalAgentHookFootprint(footprintOptions))
  return trackAgentHookBirthProof(
    withinWait(
      (signal, deadline) =>
        readFootprintAfterLoginShellHomes(deadline, signal, adoptHomes, readFootprint),
      waitMs
    ).then(async (footprint) => {
      console.log(`[agent-hooks] new-profile check: existing hooks ${footprint}`)
      if (footprint === 'absent' && !isHookStartupQuitting(store)) {
        await commitAdmission(store, true)
      }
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
