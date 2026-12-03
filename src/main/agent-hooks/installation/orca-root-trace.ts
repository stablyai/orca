import { AGENT_HOOK_CONSENT_ACTIVE } from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { openDirectorySync } from '../../../shared/open-directory'
import type { AgentHookFootprint } from './agent-hook-footprint-file'

let traceAtEntry: AgentHookFootprint = 'unknown'

/** Anything already inside one of Orca's own folders was left by an earlier Orca. */
export function readOrcaRootTrace(roots: readonly string[]): AgentHookFootprint {
  let result: AgentHookFootprint = 'absent'
  for (const root of roots) {
    try {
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
export function captureOrcaRootTraceAtEntry(roots: readonly string[]): void {
  if (AGENT_HOOK_CONSENT_ACTIVE) {
    traceAtEntry = readOrcaRootTrace(roots)
  }
}

export function orcaRootTraceAtEntry(): AgentHookFootprint {
  return traceAtEntry
}
