// Honor FREEHAND_HOME so managed hooks land in the config.json Freehand actually reads.
import { homedir } from 'node:os'
import { join } from 'node:path'

const FREEHAND_SCRIPT_BASE = 'freehand-hook'

export const FREEHAND_HOOK_EVENTS = [
  'on_session_start',
  'pre_bash',
  'post_bash',
  'post_turn'
] as const
export type FreehandHookEvent = (typeof FREEHAND_HOOK_EVENTS)[number]

export function getFreehandConfigPath(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env.FREEHAND_HOME?.trim()
  return explicit ? join(explicit, 'config.json') : join(homedir(), '.freehand', 'config.json')
}

export function getFreehandRemoteConfigPath(remoteHome: string): string {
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
