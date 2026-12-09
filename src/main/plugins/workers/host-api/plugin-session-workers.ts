import { isOrcaSessionId } from '../../../../shared/agent-session/identity/orca-session-address'
import type { PluginHostResult } from '../../../../shared/plugins/workers/plugin-host-api'
import { canonicalOrcaSessionId } from '../../../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import {
  resolveLineageRunningSession,
  type AgentSessionRecordReader
} from '../../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'

type WorkerLink = {
  creatorOrcaSessionId: string | null
  assigneeOrcaSessionId: string | null
  serverEnvironmentId: string | null
}
type Dispatches = {
  listDispatchIdsCreatedBySession(session: string, limit: number): string[]
  listDispatchLinksByIds(ids: string[]): WorkerLink[]
}

/** Direct, supervised Dispatches only: provider subagents, terminal handles and pane addresses are not native session identities. */
export function readPluginSessionWorkers(
  sessionId: string,
  records: AgentSessionRecordReader | null,
  getDispatches: () => Dispatches,
  ownerCanSee: (id: string, workspaceId: string) => boolean
): PluginHostResult<'agent.listSessionWorkers'> {
  const empty = { workers: [], truncated: false }
  if (!records || !isOrcaSessionId(sessionId)) {
    return empty
  }
  const parentRoot = canonicalOrcaSessionId(sessionId, records)
  const current = (root: string) => {
    if (!isOrcaSessionId(root)) {
      return null
    }
    const live = resolveLineageRunningSession(records, root)
    if (
      live.kind !== 'here' ||
      live.record.location.executionHostId !== 'local' ||
      live.record.ownerObservation.claimStatus === 'conflicted' ||
      live.lineage.some(
        (id) => records.isSessionUnreadable?.(id) || (records.listClearedFrom?.(id).length ?? 0) > 1
      ) ||
      !ownerCanSee(live.sessionId, live.record.location.workspaceId) ||
      records.isSessionTabRetired?.(live.sessionId) ||
      canonicalOrcaSessionId(root, records) !== root
    ) {
      return null
    }
    return live
  }
  const parent = current(parentRoot)
  if (!parent || (sessionId !== parentRoot && parent.sessionId !== sessionId)) {
    return empty
  }
  const db = getDispatches()
  const ids = db.listDispatchIdsCreatedBySession(parentRoot, 51)
  const rows = db.listDispatchLinksByIds(ids.slice(0, 50))
  const workers: PluginHostResult<'agent.listSessionWorkers'>['workers'] = []
  const seen = new Set<string>()
  for (const row of rows) {
    const childRoot = row.assigneeOrcaSessionId
    if (
      row.creatorOrcaSessionId !== parentRoot ||
      row.serverEnvironmentId !== null ||
      !childRoot ||
      childRoot === parentRoot ||
      seen.has(childRoot)
    ) {
      continue
    }
    const child = current(childRoot)
    if (!child || child.sessionId === parent.sessionId) {
      continue
    }
    seen.add(childRoot)
    workers.push({
      hostId: 'local',
      parentSessionId: parent.sessionId,
      parentOrcaSessionId: parentRoot,
      childSessionId: child.sessionId,
      childOrcaSessionId: childRoot
    })
  }
  return { workers, truncated: ids.length > 50 }
}
