import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import {
  AGENT_HOOK_BIRTH_ADMISSION,
  AGENT_HOOK_CONSENT_ACTIVE,
  type AgentHookAdmission
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type { AgentHookFootprint } from './agent-hook-footprint-file'
import type { LocalAgentHookAccountPaths } from './local-agent-hook-footprint'
import { trackAgentHookBirthProof } from './agent-hook-birth-proof-pending'
import { orcaRootTraceAtEntry } from './orca-root-trace'

const FOOTPRINT_WAIT_MS = 2_000

type BirthProofStore = {
  profileBornThisLoad: boolean
  updateSettings: (updates: { agentHookAdmission: AgentHookAdmission }) => unknown
}

type BirthProofOptions = {
  active?: boolean
  rootTrace?: AgentHookFootprint
  waitMs?: number
  readFootprint?: (paths: LocalAgentHookAccountPaths) => Promise<AgentHookFootprint>
}

function envHome(name: string): string[] {
  const value = process.env[name]
  return value && isAbsolute(value) ? [value] : []
}

function localAccountPaths(dataRoot: string): LocalAgentHookAccountPaths {
  return {
    userHome: homedir(),
    dataRoot,
    claudeHomes: envHome('CLAUDE_CONFIG_DIR'),
    codexHomes: envHome('CODEX_HOME'),
    observedClaudeConfigDirsPath: join(dataRoot, 'claude-observed-config-dirs.json')
  }
}

async function readFootprintOffMain(
  paths: LocalAgentHookAccountPaths
): Promise<AgentHookFootprint> {
  const { readLocalAgentHookFootprintOffMain } =
    await import('../../codex/trust/project-trust/codex-project-trust-worker-client')
  return readLocalAgentHookFootprintOffMain(paths)
}

function withinWait(
  read: Promise<AgentHookFootprint>,
  waitMs: number
): Promise<AgentHookFootprint> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve('unknown'), waitMs)
    void read
      .catch((): AgentHookFootprint => 'unknown')
      .then((footprint) => {
        clearTimeout(timer)
        resolve(footprint)
      })
  })
}

/**
 * Null means this profile keeps installing by default and startup must not wait: it was saved before, or
 * something of Orca was already on this computer. Otherwise startup waits for the returned check, which
 * records the profile as new only when no agent config holds an Orca hook either.
 */
export function startAgentHookBirthProof(
  store: BirthProofStore,
  dataRoot: string,
  options: BirthProofOptions = {}
): Promise<void> | null {
  if (
    !(options.active ?? AGENT_HOOK_CONSENT_ACTIVE) ||
    !store.profileBornThisLoad ||
    (options.rootTrace ?? orcaRootTraceAtEntry()) !== 'absent'
  ) {
    return null
  }
  const read = (options.readFootprint ?? readFootprintOffMain)(localAccountPaths(dataRoot))
  return trackAgentHookBirthProof(
    withinWait(read, options.waitMs ?? FOOTPRINT_WAIT_MS).then((footprint) => {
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
export function ensureAgentHookBirthProof(
  store: BirthProofStore,
  dataRoot: string
): Promise<void> | null {
  processProof ??= { proof: startAgentHookBirthProof(store, dataRoot) }
  return processProof.proof
}
