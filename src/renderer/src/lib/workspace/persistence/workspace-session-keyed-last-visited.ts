import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { WorkspaceSessionPatch } from '../../../../../shared/workspace-session/workspace-session-state-types'
import type {
  AcknowledgedWorkspaceSessionEntries,
  WorkspaceSessionFieldEntries
} from './workspace-session-acknowledged-entries'
import { LAST_VISITED_KEYED_FIELD } from './workspace-session-keyed-scopes'

/** Hosts main holds no visit record for take the host's full record, as the whole split sends it;
 *  entries would merge where the whole write replaces. False when a key is contested. */
export function carryWholeLastVisitedWhereUnacknowledged(args: {
  source: Readonly<Record<string, number>>
  entriesByHost: Map<ExecutionHostId, WorkspaceSessionFieldEntries>
  fieldsByHost: Map<ExecutionHostId, WorkspaceSessionPatch>
  acknowledged: AcknowledgedWorkspaceSessionEntries
  ownerOf: (key: string) => { hostId: ExecutionHostId; worktreeId: string } | null
  isContested: (worktreeId: string, key: string) => boolean
}): boolean {
  const { source, entriesByHost, fieldsByHost, acknowledged, ownerOf, isContested } = args
  for (const [hostId, hostEntries] of entriesByHost) {
    if (
      !hostEntries[LAST_VISITED_KEYED_FIELD] ||
      acknowledged.hasAcknowledgedField(hostId, LAST_VISITED_KEYED_FIELD)
    ) {
      continue
    }
    const whole: Record<string, number> = {}
    for (const [key, value] of Object.entries(source)) {
      const owner = ownerOf(key)
      if (owner?.hostId !== hostId) {
        continue
      }
      if (isContested(owner.worktreeId, key)) {
        return false
      }
      whole[key] = value
    }
    delete hostEntries[LAST_VISITED_KEYED_FIELD]
    let hostFields = fieldsByHost.get(hostId)
    if (!hostFields) {
      hostFields = {}
      fieldsByHost.set(hostId, hostFields)
    }
    hostFields.lastVisitedAtByWorktreeId = whole
  }
  return true
}
