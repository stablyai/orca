// Honor FREEHAND_HOME so managed hooks land in the config.json Freehand actually reads.
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import {
  isAgentStatusHooksEnabledForAgent,
  type AgentStatusHooksSettings
} from '../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import {
  resolveTuiAgentLaunchEnv,
  type AgentLaunchProfileSettings
} from '../../shared/agent-launch/choices/tui-agent-launch-defaults'
import { resolveAbsoluteDirOverride } from '../../shared/file-access/absolute-dir-override'

const FREEHAND_SCRIPT_BASE = 'freehand-hook'

export const FREEHAND_HOOK_EVENTS = [
  'on_session_start',
  'pre_bash',
  'post_bash',
  'post_turn'
] as const
export type FreehandHookEvent = (typeof FREEHAND_HOOK_EVENTS)[number]

export type FreehandHookTargetOptions = {
  freehandHome?: string
  launchSettings?: AgentLaunchProfileSettings
}

export function getFreehandConfigPath(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env.FREEHAND_HOME?.trim()
  return explicit ? join(explicit, 'config.json') : join(homedir(), '.freehand', 'config.json')
}

export function getFreehandLaunchEnvHome(
  settings: AgentLaunchProfileSettings | undefined
): string | null {
  const value = resolveTuiAgentLaunchEnv('freehand', settings).FREEHAND_HOME
  const resolved = resolveAbsoluteDirOverride(value, '')
  return resolved || null
}

/**
 * Resolve the primary config.json to report status for and every local config.json that hook
 * installation or removal should reconcile (process profile + launch-settings FREEHAND_HOME).
 */
export function getFreehandTargetConfigPaths(
  options?: FreehandHookTargetOptions,
  env: NodeJS.ProcessEnv = process.env
): { primary: string; all: string[] } {
  const explicitHome = options?.freehandHome?.trim()
  if (explicitHome) {
    const configPath = join(explicitHome, 'config.json')
    return { primary: configPath, all: [configPath] }
  }
  const processConfig = getFreehandConfigPath(env)
  const launchHome = getFreehandLaunchEnvHome(options?.launchSettings)
  const launchConfig = launchHome ? join(launchHome, 'config.json') : null
  if (launchConfig && resolve(launchConfig) !== resolve(processConfig)) {
    return { primary: launchConfig, all: [processConfig, launchConfig] }
  }
  return { primary: processConfig, all: [processConfig] }
}

/** Whether a settings save moved Freehand launches to a new FREEHAND_HOME needing hooks. */
export function freehandLaunchNeedsHooks(
  before: AgentLaunchProfileSettings,
  after: AgentLaunchProfileSettings & NonNullable<AgentStatusHooksSettings>
): boolean {
  if (
    before.agentDefaultEnv?.freehand === after.agentDefaultEnv?.freehand ||
    !isAgentStatusHooksEnabledForAgent(after, 'freehand')
  ) {
    return false
  }
  return getFreehandLaunchEnvHome(before) !== getFreehandLaunchEnvHome(after)
}

const heldFreehandRepairs = new WeakMap<Promise<void>, WeakMap<object, string | null>>()

export function claimHeldFreehandRepair(
  proof: Promise<void>,
  owner: object,
  settings: AgentLaunchProfileSettings
): boolean {
  const repairs = heldFreehandRepairs.get(proof) ?? new WeakMap<object, string | null>()
  heldFreehandRepairs.set(proof, repairs)
  const home = getFreehandLaunchEnvHome(settings)
  if (repairs.has(owner) && repairs.get(owner) === home) {
    return false
  }
  repairs.set(owner, home)
  return true
}

/** Forget a held claim whose install failed, so the same target can be repaired again. */
export function releaseHeldFreehandRepair(
  proof: Promise<void>,
  owner: object,
  statuses: readonly { agent: string; state: string }[]
): void {
  const freehand = statuses.find((status) => status.agent === 'freehand')
  if (freehand && (freehand.state === 'error' || freehand.state === 'partial')) {
    heldFreehandRepairs.get(proof)?.delete(owner)
  }
}

export function getFreehandRemoteConfigPath(remoteHome: string, freehandHomeDir?: string): string {
  const explicit = freehandHomeDir?.trim()
  if (explicit) {
    return `${explicit.replace(/\/+$/, '') || '/'}/config.json`
  }
  return `${remoteHome.replace(/\/+$/, '')}/.freehand/config.json`
}

export function getFreehandManagedScriptFileName(): string {
  return process.platform === 'win32' ? `${FREEHAND_SCRIPT_BASE}.cmd` : `${FREEHAND_SCRIPT_BASE}.sh`
}

export function getFreehandPosixManagedScriptFileName(): string {
  return `${FREEHAND_SCRIPT_BASE}.sh`
}

export function getFreehandManagedScriptPath(): string {
  return join(homedir(), '.orca', 'agent-hooks', getFreehandManagedScriptFileName())
}

// Freehand executes hook commands via shell=True; quote paths so spaces and metacharacters stay literal.
export function getFreehandManagedCommand(scriptPath: string): string {
  if (process.platform === 'win32') {
    return `"${scriptPath.replaceAll('"', '\\"')}"`
  }
  return `'${scriptPath.replaceAll("'", "'\\''")}'`
}

export function getFreehandRemoteManagedCommand(scriptPath: string): string {
  return `'${scriptPath.replaceAll("'", "'\\''")}'`
}
