// Honor CODA_HOME so hooks land in the config coda actually reads.
import { homedir } from 'node:os'
import { join } from 'node:path'

const CODA_SCRIPT_BASE = 'coda-hook'

// Coda hook events follow its documented lifecycle (hooks.md).
export const CODA_HOOK_EVENTS = [
  'SessionStart',
  'UserPromptSubmit',
  'PreToolUse',
  'PostToolUse',
  'Stop',
  'SessionEnd'
] as const
export type CodaHookEvent = (typeof CODA_HOOK_EVENTS)[number]

export function getCodaConfigPath(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env.CODA_HOME?.trim()
  return explicit ? join(explicit, 'settings.json') : join(homedir(), '.coda', 'settings.json')
}

export function getCodaRemoteConfigPath(remoteHome: string): string {
  return `${remoteHome.replace(/\/+$/, '')}/.coda/settings.json`
}

export function getCodaManagedScriptFileName(): string {
  return process.platform === 'win32' ? `${CODA_SCRIPT_BASE}.cmd` : `${CODA_SCRIPT_BASE}.sh`
}

export function getCodaPosixManagedScriptFileName(): string {
  return `${CODA_SCRIPT_BASE}.sh`
}

export function getCodaManagedScriptPath(): string {
  return getSharedCodaScriptPath(getCodaManagedScriptFileName())
}

function getSharedCodaScriptPath(scriptFileName: string): string {
  return join(homedir(), '.orca', 'agent-hooks', scriptFileName)
}

// Coda tokenizes hook commands before direct execution; quote paths to preserve Windows separators and spaces.
export function getCodaManagedCommand(scriptPath: string): string {
  return scriptPath.includes("'")
    ? `"${scriptPath.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`
    : `'${scriptPath}'`
}

export function getCodaRemoteManagedCommand(scriptPath: string): string {
  return getCodaManagedCommand(scriptPath)
}

// Normalize Windows separators before matching the managed script.
export function isCodaManagedCommand(command: string | null | undefined): boolean {
  return (
    typeof command === 'string' && command.replaceAll('\\', '/').includes('agent-hooks/coda-hook')
  )
}
