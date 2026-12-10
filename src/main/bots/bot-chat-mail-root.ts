// A mail address names a conversation by its /clear root; the stored Home may be a successor.
import { parseOrcaSessionAddress } from '../../shared/agent-session/identity/orca-session-address'
import { createChatOrcaSessionIdResolver } from '../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import { readAgentSessionRecordStore } from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'

/** Whether `toHandle` names the same conversation `onlyTo` does, by their /clear roots. */
export function botChatMailMatchesRoot(toHandle: string, onlyTo: string): boolean {
  const rootOf = createChatOrcaSessionIdResolver(readAgentSessionRecordStore())
  const wanted = rootOf(onlyTo)
  const addressed = parseOrcaSessionAddress(toHandle)
  return addressed ? rootOf(addressed) === wanted : toHandle.endsWith(onlyTo)
}
