import { isOrcaSessionId } from '../../../../shared/agent-session/identity/orca-session-address'
import type { PluginHostResult } from '../../../../shared/plugins/workers/plugin-host-api'
import { canonicalOrcaSessionId } from '../../../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import {
  resolveLineageRunningSession,
  type AgentSessionRecordReader
} from '../../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'

type Dispatches = {
  listSessionWorkerCandidates(
    session: string,
    limit: number
  ): { child: string | null; effects: string | null }[]
}

// A dispatch can assign an existing chat; only native worker start records a created agent session.
function createdAgentSession(serialized: string | null, root: string): boolean {
  if (!serialized) {
    return false
  }
  try {
    const effects: unknown = JSON.parse(serialized)
    return (
      Array.isArray(effects) &&
      effects.some(
        (e: unknown) =>
          typeof e === 'object' &&
          e !== null &&
          'kind' in e &&
          e.kind === 'terminal' &&
          'role' in e &&
          e.role === 'agent' &&
          'action' in e &&
          e.action === 'created' &&
          'sessionId' in e &&
          e.sessionId === root
      )
    )
  } catch {
    return false
  }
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
      live.record.location.wslDistro ||
      live.record.ownerObservation.claimStatus === 'conflicted' ||
      live.lineage.some(
        (id) => records.isSessionUnreadable?.(id) || (records.listClearedFrom?.(id).length ?? 0) > 1
      ) ||
      !ownerCanSee(live.sessionId, live.record.location.workspaceId) ||
      (records.isSessionTabRetired?.(live.sessionId) &&
        !records.isSessionInBackground?.(live.sessionId)) ||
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
  const workers: PluginHostResult<'agent.listSessionWorkers'>['workers'] = []
  const seen = new Set<string>()
  const rows = getDispatches().listSessionWorkerCandidates(parentRoot, 51)
  for (const row of rows.slice(0, 50)) {
    const childRoot = row.child
    if (
      !childRoot ||
      childRoot === parentRoot ||
      seen.has(childRoot) ||
      !createdAgentSession(row.effects, childRoot)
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
  return { workers, truncated: rows.length > 50 }
}
