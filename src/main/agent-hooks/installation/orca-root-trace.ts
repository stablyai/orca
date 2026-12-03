import { existsSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { AGENT_HOOK_CONSENT_ACTIVE } from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { openDirectorySync } from '../../../shared/open-directory'
import { ORCAD_MANAGED_ACTIVATION_ROOT_ENV } from '../../../shared/remote-runtime/serve-supervisor/orcad-managed-launch-env'
import { ORCAD_AGENT_HOOK_FRESH_HOST_ENV } from '../../../shared/remote-runtime/serve-supervisor/orcad-server-launch-env'
import type { AgentHookFootprint } from './agent-hook-footprint-file'

let traceAtEntry: AgentHookFootprint = 'unknown'
let capturedAtEntry = false

/**
 * Anything already inside one of Orca's own folders was left by an earlier Orca. `savedProfileMarkers` are
 * checked first so a saved profile costs one file check. Windows cannot read one entry without listing the
 * whole folder, so there an Orca folder that exists counts as a trace, even when empty.
 */
export function readOrcaRootTrace(
  roots: readonly string[],
  savedProfileMarkers: readonly string[] = [],
  listFolders = process.platform !== 'win32'
): AgentHookFootprint {
  if (savedProfileMarkers.some((marker) => existsSync(marker))) {
    return 'present'
  }
  let result: AgentHookFootprint = 'absent'
  for (const root of roots) {
    try {
      if (!listFolders) {
        statSync(root)
        return 'present'
      }
      const directory = openDirectorySync(root)
      try {
        if (directory.readSync() !== null) {
          return 'present'
        }
      } finally {
        directory.closeSync()
      }
    } catch (error) {
      if (!isDefinitiveAbsence(error)) {
        result = 'unknown'
      }
    }
  }
  return result
}

/** Must run before this process writes into those folders; a later read would see its own files. */
export function captureOrcaRootTraceAtEntry(
  roots: readonly string[],
  savedProfileMarkers: readonly string[]
): void {
  if (AGENT_HOOK_CONSENT_ACTIVE) {
    traceAtEntry = readOrcaRootTrace(roots, savedProfileMarkers)
    capturedAtEntry = true
  }
}

/**
 * A server a desktop deployed cannot tell its own fresh files from an earlier Orca's, so it takes the
 * deploying desktop's check, made before the first write. A process that captured its own never does.
 */
export function isFreshHostServerLaunch(
  env: NodeJS.ProcessEnv,
  active = AGENT_HOOK_CONSENT_ACTIVE,
  home = homedir()
): boolean {
  return (
    active &&
    Boolean(env[ORCAD_MANAGED_ACTIVATION_ROOT_ENV]) &&
    env[ORCAD_AGENT_HOOK_FRESH_HOST_ENV] === '1' &&
    // The desktop checked the default folders only; a server kept anywhere else stays on automatic setup.
    env.ORCA_USER_DATA === join(home, '.orca')
  )
}

export function orcaRootTraceAtEntry(env: NodeJS.ProcessEnv = process.env): AgentHookFootprint {
  return !capturedAtEntry && isFreshHostServerLaunch(env) ? 'absent' : traceAtEntry
}
