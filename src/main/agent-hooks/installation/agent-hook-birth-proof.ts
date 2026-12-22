import {
  AGENT_HOOK_BIRTH_ADMISSION,
  readAgentHookAdmissionPhase,
  type AgentHookAdmission
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { OnboardingState } from '../../../shared/onboarding/onboarding-state-types'
import { isHostShuttingDown } from '../../startup/quit/host-shutdown-state'
import { quitTeardownStartGate } from '../../startup/quit/quit-teardown-start-gate'
import type {
  LocalAgentHookFootprint,
  LocalAgentHookFootprintOptions
} from './local-agent-hook-footprint'
import { orcaRootTraceAtEntry, type OrcaRootTrace } from './orca-root-trace'

const FOOTPRINT_WAIT_MS = 10_000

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

type AdmissionSettings = Partial<Pick<GlobalSettings, 'agentHookAdmission' | 'agentDefaultSurface'>>
type AdmissionPatch = { agentHookAdmission: AgentHookAdmission; agentStatusHooksEnabled: boolean }
export type BirthProofStore = {
  profileBornThisLoad: boolean
  isWritesFrozen?: () => boolean
  getSettings?: () => AdmissionSettings
  getOnboarding?: () => Pick<OnboardingState, 'closedAt'>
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
  const state = store.getOnboarding?.()
  return state?.closedAt != null
}

const waiting: AdmissionPatch = {
  agentStatusHooksEnabled: false,
  agentHookAdmission: { ...AGENT_HOOK_BIRTH_ADMISSION, autoOff: true }
}

async function commitAdmission(
  store: BirthProofStore,
  birthEnv?: NodeJS.ProcessEnv
): Promise<void> {
  const patch = { ...waiting }
  const barrier = pendingProof
  let admitted = false
  let decided = false
  try {
    await store.updateSettingsAndFlush(patch, {
      notifyListeners: true,
      shouldUpdate: (current) => {
        if (
          isHookStartupQuitting(store) ||
          (birthEnv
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
            ? { version: 3, phase: 'awaiting_launch' }
            : { version: 3, phase: 'settled', autoOff: true }
        }
        admitted = !!birthEnv || decided
        return admitted
      },
      // Listeners must see the committed decision without the tentative-write hold.
      onCommitted: () => {
        for (const name of ['GROK_HOME', 'KIRO_HOME'] as const) {
          if (admitted && birthEnv?.[name] && !process.env[name]) {
            process.env[name] = birthEnv[name]
          }
        }
        if (pendingProof === barrier) {
          pendingProof = null
        }
      }
    })
  } catch (error) {
    // A failed first write must not expose the legacy default to startup owners.
    if (birthEnv && !store.getSettings?.().agentHookAdmission && !isHookStartupQuitting(store)) {
      store.updateSettings?.(waiting)
    }
    throw error
  }
  if (birthEnv && !decided && setupClosed(store)) {
    await advanceAgentHookAdmission(store)
  }
}

export function advanceAgentHookAdmission(store: BirthProofStore): Promise<void> | null {
  if (
    pendingProof ||
    readAgentHookAdmissionPhase(store.getSettings?.()) !== 'waiting' ||
    !setupClosed(store) ||
    isHookStartupQuitting(store)
  ) {
    return null
  }
  return trackAgentHookBirthProof(Promise.resolve().then(() => commitAdmission(store)))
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

export function startAgentHookBirthProof(
  store: BirthProofStore,
  options: BirthProofOptions = {}
): Promise<void> | null {
  if (store.getSettings?.().agentHookAdmission?.version === 3) {
    return advanceAgentHookAdmission(store)
  }
  if (
    options.active === false ||
    (options.isServeMode ?? process.argv.includes('--serve')) ||
    !store.profileBornThisLoad ||
    (options.rootTrace ?? orcaRootTraceAtEntry()) !== 'absent'
  ) {
    return null
  }
  const env = { ...process.env }
  const waitMs = options.waitMs ?? FOOTPRINT_WAIT_MS
  const readFootprint =
    options.readFootprint ??
    (async (input: LocalAgentHookFootprintOptions) =>
      (await import('./local-agent-hook-footprint')).readLocalAgentHookFootprint(input))
  return trackAgentHookBirthProof(
    withinWait(async (signal, deadline) => {
      const adoptHomes =
        options.adoptLoginShellHomes ??
        (options.readFootprint
          ? undefined
          : (await import('./agent-home-login-shell')).adoptLoginShellAgentHomesForBirthProof.bind(
              null,
              env
            ))
      const initial = { ...env }
      const timeoutMs = deadline - performance.now()
      const [adopted, footprint] = await Promise.all([
        adoptHomes?.({ signal, timeoutMs }) ?? true,
        readFootprint({ env: initial, timeoutMs })
      ])
      if (!adopted || signal.aborted) {
        return 'unknown'
      }
      // Defaults were checked in parallel. Only login-only overrides can add paths.
      if (
        footprint === 'absent' &&
        (initial.GROK_HOME !== env.GROK_HOME || initial.KIRO_HOME !== env.KIRO_HOME)
      ) {
        return readFootprint({ env, timeoutMs: deadline - performance.now() })
      }
      return footprint
    }, waitMs).then(async (footprint) => {
      console.log(`[agent-hooks] new-profile check: existing hooks ${footprint}`)
      if (footprint === 'absent' && !isHookStartupQuitting(store)) {
        await commitAdmission(store, env)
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
