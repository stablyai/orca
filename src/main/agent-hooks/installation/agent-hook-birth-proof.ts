import {
  AGENT_HOOK_BIRTH_ADMISSION,
  AGENT_HOOK_CONSENT_ACTIVE,
  type AgentHookAdmission
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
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

const dispatchedHeldHermesRepairs = new WeakMap<Promise<void>, WeakSet<object>>()

export function claimHeldHermesRepair(proof: Promise<void>, owner: object): boolean {
  const owners = dispatchedHeldHermesRepairs.get(proof) ?? new WeakSet<object>()
  dispatchedHeldHermesRepairs.set(proof, owners)
  if (owners.has(owner)) {
    return false
  }
  owners.add(owner)
  return true
}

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

export type BirthProofStore = {
  profileBornThisLoad: boolean
  isWritesFrozen?: () => boolean
  updateSettingsAndFlush: (
    updates: { agentHookAdmission: AgentHookAdmission },
    options?: { shouldUpdate?: (current: { agentHookAdmission?: AgentHookAdmission }) => boolean }
  ) => Promise<unknown>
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
        await store.updateSettingsAndFlush(
          { agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION },
          {
            shouldUpdate: (current) =>
              current.agentHookAdmission === undefined && !isHookStartupQuitting(store)
          }
        )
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
