import {
  AGENT_HOOK_BIRTH_ADMISSION,
  AGENT_HOOK_CONSENT_ACTIVE,
  type AgentHookAdmission
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type {
  LocalAgentHookFootprint,
  LocalAgentHookFootprintOptions
} from './local-agent-hook-footprint'
import { trackAgentHookBirthProof } from './agent-hook-birth-proof-pending'
import { orcaRootTraceAtEntry, type OrcaRootTrace } from './orca-root-trace'

const FOOTPRINT_WAIT_MS = 2_000

export type BirthProofStore = {
  profileBornThisLoad: boolean
  updateSettings: (updates: { agentHookAdmission: AgentHookAdmission }) => unknown
}

export type BirthProofOptions = {
  active?: boolean
  rootTrace?: OrcaRootTrace
  waitMs?: number
  adoptLoginShellHomes?: () => Promise<void>
  readFootprint?: (options: LocalAgentHookFootprintOptions) => Promise<LocalAgentHookFootprint>
}

async function adoptLoginShellHomesDefault(): Promise<void> {
  const { adoptLoginShellAgentHomes } = await import('./agent-home-login-shell')
  await adoptLoginShellAgentHomes()
}

async function readLocalFootprintDefault(
  options: LocalAgentHookFootprintOptions
): Promise<LocalAgentHookFootprint> {
  const { readLocalAgentHookFootprint } = await import('./local-agent-hook-footprint')
  return readLocalAgentHookFootprint(options)
}

function withinWait(
  read: Promise<LocalAgentHookFootprint>,
  waitMs: number
): Promise<LocalAgentHookFootprint> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve('unknown'), waitMs)
    void read
      .catch((): LocalAgentHookFootprint => 'unknown')
      .then((footprint) => {
        clearTimeout(timer)
        resolve(footprint)
      })
  })
}

async function readFootprintAfterLoginShellHomes(
  waitMs: number,
  adoptHomes: (() => Promise<void>) | undefined,
  readFootprint: (options: LocalAgentHookFootprintOptions) => Promise<LocalAgentHookFootprint>
): Promise<LocalAgentHookFootprint> {
  const startedAt = Date.now()
  if (adoptHomes) {
    await adoptHomes()
  }
  const remainingMs = waitMs - (Date.now() - startedAt)
  if (remainingMs <= 0) {
    return 'unknown'
  }
  return readFootprint({ timeoutMs: remainingMs })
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
    !store.profileBornThisLoad ||
    (options.rootTrace ?? orcaRootTraceAtEntry()) !== 'absent'
  ) {
    return null
  }
  const waitMs = options.waitMs ?? FOOTPRINT_WAIT_MS
  const adoptHomes =
    options.adoptLoginShellHomes ??
    (options.readFootprint ? undefined : adoptLoginShellHomesDefault)
  const readFootprint = options.readFootprint ?? readLocalFootprintDefault
  const read = readFootprintAfterLoginShellHomes(waitMs, adoptHomes, readFootprint)
  return trackAgentHookBirthProof(
    withinWait(read, waitMs).then((footprint) => {
      // Reached only for a profile created by this launch with no Orca folder around it.
      console.log(`[agent-hooks] new-profile check: existing hooks ${footprint}`)
      if (footprint === 'absent') {
        store.updateSettings({ agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION })
      }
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
