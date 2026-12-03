import { existsSync, statSync } from 'node:fs'
import { AGENT_HOOK_CONSENT_ACTIVE } from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { openDirectorySync } from '../../../shared/open-directory'
import type { AgentHookFootprint } from './agent-hook-footprint-file'

let traceAtEntry: AgentHookFootprint = 'unknown'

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
  }
}

export function orcaRootTraceAtEntry(): AgentHookFootprint {
  return traceAtEntry
}
