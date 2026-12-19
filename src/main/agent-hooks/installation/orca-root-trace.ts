import { AGENT_HOOK_CONSENT_ACTIVE } from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import {
  knownOrcaAccountRoots,
  readOrcaRootTrace,
  savedOrcaProfileMarkers,
  type OrcaRootTrace
} from '../../../shared/agent-hook-listener/configuration/orca-root-trace-read'

let traceAtEntry: OrcaRootTrace = 'unknown'

export { knownOrcaAccountRoots, readOrcaRootTrace, savedOrcaProfileMarkers, type OrcaRootTrace }

/** Must run before this process writes into those folders; a later read would see its own files. */
export function captureOrcaRootTraceAtEntry(
  roots: readonly string[],
  savedProfileMarkers: readonly string[],
  active = AGENT_HOOK_CONSENT_ACTIVE
): void {
  if (active) {
    traceAtEntry = readOrcaRootTrace(roots, savedProfileMarkers)
  }
}

export function orcaRootTraceAtEntry(): OrcaRootTrace {
  return traceAtEntry
}
