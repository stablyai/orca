import { existsSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { AGENT_HOOK_CONSENT_ACTIVE } from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { openDirectorySync } from '../../../shared/open-directory'
import { ORCAD_MANAGED_ACTIVATION_ROOT_ENV } from '../../../shared/remote-runtime/serve-supervisor/orcad-managed-launch-env'
import {
  ORCA_SERVE_DESKTOP_PROFILE_ENV,
  ORCAD_AGENT_HOOK_FRESH_HOST_ENV
} from '../../../shared/remote-runtime/serve-supervisor/orcad-server-launch-env'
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
  savedProfileMarkers: readonly string[],
  active = AGENT_HOOK_CONSENT_ACTIVE
): void {
  if (active) {
    traceAtEntry = readOrcaRootTrace(roots, savedProfileMarkers)
    capturedAtEntry = true
  }
}

/** The files that mean a profile was saved in this data folder. */
export function savedOrcaProfileMarkers(userDataPath: string): string[] {
  return ['orca-profile-index.json', 'orca-profile-index.json.bak', 'orca-data.json'].map((name) =>
    join(userDataPath, name)
  )
}

/**
 * A server someone started themselves (`orca serve`, or the server binary) decides for itself, like
 * the desktop: it looks at its own folders before writing. One a desktop deployed never looks, because
 * the deploy's files are already there; it takes the desktop's check instead.
 */
export function captureHandStartedServerTraceAtEntry(
  userDataPath: string,
  env: NodeJS.ProcessEnv = process.env,
  active = AGENT_HOOK_CONSENT_ACTIVE,
  home = homedir()
): void {
  // `orca serve` and a deploying desktop both write here before the server starts, so each looks first.
  if (!env[ORCAD_MANAGED_ACTIVATION_ROOT_ENV] && env[ORCA_SERVE_DESKTOP_PROFILE_ENV] !== '1') {
    captureOrcaRootTraceAtEntry(
      [userDataPath, join(home, '.orca')],
      savedOrcaProfileMarkers(userDataPath),
      active
    )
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
  if (!active || env[ORCAD_AGENT_HOOK_FRESH_HOST_ENV] !== '1') {
    return false
  }
  // `orca serve` looked at this server's own data folder before unpacking into it.
  if (env[ORCA_SERVE_DESKTOP_PROFILE_ENV] === '1') {
    return true
  }
  // The desktop checked the default folders only; a deployed server kept anywhere else stays on automatic setup.
  return (
    Boolean(env[ORCAD_MANAGED_ACTIVATION_ROOT_ENV]) && env.ORCA_USER_DATA === join(home, '.orca')
  )
}

export function orcaRootTraceAtEntry(env: NodeJS.ProcessEnv = process.env): AgentHookFootprint {
  return !capturedAtEntry && isFreshHostServerLaunch(env) ? 'absent' : traceAtEntry
}
