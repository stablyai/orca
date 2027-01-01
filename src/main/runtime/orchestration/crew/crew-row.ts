import type { OrchestrationCrewRow } from '#shared/orchestration/orchestration-crew'
import type { FleetDurableWorker } from '#shared/orchestration/fleet/orchestration-fleet-projection'
import { statusForFleetWorker } from '#shared/orchestration/fleet/orchestration-fleet-status-index'
import {
  projectLiveness,
  sessionActivityEvidence
} from '#shared/orchestration/fleet/orchestration-fleet-worker-projection'
import { isStructuredWorkerHandle } from '#shared/orchestration/workers/structured-worker-handle'
import { createLineageRunningSessionResolver } from '../addressing/session-lineage/structured-session-lineage'
import type { OrchestrationDb } from '../db/orchestration-db'
import { createSessionWorkerLivenessReader } from '../workers/lifecycle/session-worker-liveness'
import type { CrewRelevance } from './crew-changes'
import type { CrewHostDerivation } from './crew-host-derivation'
import type { Party } from './crew-parties'
import type { CrewAssignmentRow } from './crew-query'
import type { CrewReadDependencies } from './crew-read-dependencies'
import { crewDisplayName, crewTaskDisplay } from './crew-rules'

type RunningSession = ReturnType<ReturnType<typeof createLineageRunningSessionResolver>>

type RowSources = {
  target: Party
  /** The chat that runs the party now; null for a party that is no chat. */
  live: RunningSession | null
  worker: FleetDurableWorker | undefined
  assignment: CrewAssignmentRow | undefined
}

/** Reads one party as a crew row: its name, what it is doing now and where it opens. */
export function createCrewRowReader({
  db,
  deps,
  host,
  now,
  relevance
}: {
  db: OrchestrationDb
  deps: CrewReadDependencies
  host: CrewHostDerivation
  now: number
  relevance: CrewRelevance | undefined
}) {
  const records = host.deps.records
  const runningSession = createLineageRunningSessionResolver(records)
  const observeSession = createSessionWorkerLivenessReader(db, host.deps.statuses, records)

  return (
    target: Party,
    role: OrchestrationCrewRow['role'],
    assignment?: CrewAssignmentRow
  ): OrchestrationCrewRow => {
    const display = crewTaskDisplay(assignment)
    const title = display.taskTitle || display.displayName
    const live = target.orcaSessionId ? runningSession(target.orcaSessionId) : null
    const worker = assignment ? host.workersById.get(assignment.id) : undefined
    const evidence = ownStatusEvidence(host, { target, live, worker, assignment })
    // Chats keep their own status row: their reach check queries SQLite on every Crew rebuild.
    const session = isStructuredWorkerHandle(worker?.agentTerminalHandle)
      ? observeSession(worker!)
      : undefined
    if (relevance) {
      noteRowSources(relevance, deps, { target, live, worker, assignment })
    }
    const fresh = session
      ? sessionActivityEvidence(session)
      : evidence && projectLiveness({ resource: null }, evidence, now).verdict === 'live'
        ? evidence
        : undefined
    const label = crewDisplayName(
      deps.name(target, assignment && { dispatchId: assignment.id, taskTitle: title }, records),
      title,
      'Agent'
    )!
    const openTarget = crewOpenTarget(target, live, assignment)
    return {
      partyKey: JSON.stringify([deps.hostKey, target.address]),
      role,
      label,
      agentKind:
        live?.kind === 'here'
          ? live.record.provider
          : (fresh?.activity.agentType ?? assignment?.agent ?? 'Agent'),
      status: fresh?.activity.state ?? assignmentStatus(assignment),
      ...(title && assignment ? { task: { title, state: assignment.task_status } } : {}),
      ...(assignment?.stage && !['accepted', 'ready'].includes(assignment.stage)
        ? { progress: assignment.stage.replaceAll('_', ' ') }
        : {}),
      ...(assignment?.host_label ? { hostLabel: assignment.host_label } : {}),
      ...(openTarget ? { openTarget } : {})
    }
  }
}

/** The status evidence found for a party, unless it belongs to another agent in the same pane. */
function ownStatusEvidence(
  host: CrewHostDerivation,
  { target, live, worker, assignment }: RowSources
) {
  const evidence =
    worker && !target.orcaSessionId
      ? statusForFleetWorker(worker, host.statusIndex)
      : target.paneKey
        ? host.statusesByPane.get(target.paneKey)
        : undefined
  if (!evidence || live?.kind === 'here' || worker) {
    return evidence
  }
  const { binding } = evidence
  return binding.kind !== 'unresolved' &&
    binding.terminalHandle === target.terminalHandle &&
    binding.paneKey === target.paneKey &&
    (binding.kind !== 'worker' || binding.dispatchId === assignment?.id)
    ? evidence
    : undefined
}

/** Notes every pane, chat and dispatch the row was read from. */
function noteRowSources(
  relevance: CrewRelevance,
  deps: CrewReadDependencies,
  { target, live, worker, assignment }: RowSources
): void {
  relevance.addParty(target)
  relevance.addPane(worker?.paneKey)
  relevance.addPane(target.terminalHandle ? deps.paneForHandle(target.terminalHandle) : null)
  for (const id of [
    target.orcaSessionId,
    live?.kind === 'here' ? live.sessionId : null,
    worker?.agentTerminalHandle
  ]) {
    if (id) {
      relevance.sessions.add(id)
    }
  }
  relevance.addAssignment(assignment)
}

/** What an assignment alone says about its agent, when no live status does. */
function assignmentStatus(assignment: CrewAssignmentRow | undefined) {
  if (!assignment) {
    return 'unknown'
  }
  return ['pending', 'dispatched'].includes(assignment.status) ? 'working' : 'done'
}

function crewOpenTarget(
  target: Party,
  live: RunningSession | null,
  assignment: CrewAssignmentRow | undefined
): OrchestrationCrewRow['openTarget'] {
  if (live?.kind === 'here') {
    return {
      kind: 'chat',
      sessionId: live.sessionId,
      worktreeId: live.record.location.workspaceId
    }
  }
  if (target.terminalHandle) {
    return { kind: 'terminal', handle: target.terminalHandle }
  }
  if (assignment && !assignment.host_label) {
    return { kind: 'dispatch', address: `dispatch:${assignment.id}` }
  }
  return undefined
}
