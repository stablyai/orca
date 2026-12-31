import type { StructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { createChatOrcaSessionIdResolver } from '../../addressing/session-lineage/canonical-orca-session-id'
import { resolveLineageRunningSession } from '../../addressing/session-lineage/structured-session-lineage'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { WorkerPresenceRow } from '../../db/worker-presence/worker-presence-store'
import { sessionIdFromStructuredWorkerIncarnation } from '../../terminal-authority/structured-sessions/structured-worker-incarnation'
import { chatWorkerDispatches } from './chat-worker-error-escalation'
import { reportChatWorkerStop } from './chat-worker-provider-death'
import { chatWorkerRunLiveness } from './chat-worker-runtime-events'
import type { WorkerTurnStopReportDeps } from './worker-turn-stop-report'

import type { StructuredAgentSessionRestartResume } from '../../../../native-chat/agent-session-wire/recovery/structured-agent-session-restart-resume-contract'
export type RestartWorkerChats = {
  closedFence?: (root: string) => Promise<number | undefined>
  /** Set only when the lineage's agent is proven gone; the result says whether that still holds. */
  exitedRun?: (root: string) => Promise<(() => boolean) | undefined>
  releasedChat?: (root: string) => Promise<string | undefined>
  cutByLastRun: ReadonlySet<string>
  /** The /clear root a session continues, which its Dispatch names. */
  lineageRoot: (sessionId: string) => string
  open: (sessionId: string) => Promise<unknown>
  /** What the worker last said, for the report. */
  lastOutput: (sessionId: string) => string | undefined
  startRetryResult?: (id: string) => Promise<boolean> | undefined
  offeredCuts: StructuredAgentSessionRestartResume['offeredCuts']
  stoppedTurn?: StructuredAgentSessionRestartResume['stoppedTurn']
  cutOf: StructuredAgentSessionRestartResume['cutOf']
}

export function workerRestartChats(
  host: StructuredAgentSessionHost,
  automatic: boolean,
  cutByLastRun: ReadonlySet<string>,
  lineageRoot = createChatOrcaSessionIdResolver()
) {
  const {
    restartResume,
    deps: { store, journalDatabase }
  } = host
  const closedFence = (root: string): number | undefined => {
    if (store.readOnly || !store.isSessionExplicitlyClosed(root)) {
      return undefined
    }
    const live = resolveLineageRunningSession({ getRecord: store.getConversation }, root)
    return live.kind === 'here' &&
      live.sessionId === root &&
      live.record.ownerObservation.claimStatus === 'released' &&
      live.record.ownerObservation.deathEvidence &&
      !host.reads.agentRunning(root)
      ? live.record.currentFence
      : undefined
  }
  const idleRun = (root: string) => {
    const live = resolveLineageRunningSession({ getRecord: store.getConversation }, root)
    return !store.readOnly && live.kind === 'here' && !host.reads.agentRunning(live.sessionId)
      ? { sessionId: live.sessionId, fence: live.record.currentFence }
      : undefined
  }
  return {
    cutByLastRun: automatic ? cutByLastRun : new Set<string>(),
    lineageRoot,
    open: (id: string) => host.reads.revealSession(id).catch(() => null),
    lastOutput: (id: string) => host.readStatusSummary(id)?.lastAssistantMessage,
    offeredCuts: restartResume.offeredCuts,
    cutOf: restartResume.cutOf,
    stoppedTurn: automatic ? restartResume.stoppedTurn : undefined,
    closedFence: async (root: string) => {
      const fence = closedFence(root)
      // A quit or lost connection releases the lease while the daemon can still run the agent.
      return fence !== undefined &&
        (await chatWorkerRunLiveness(root, true)) === 'exited' &&
        closedFence(root) === fence
        ? fence
        : undefined
    },
    exitedRun: async (root: string) => {
      const run = idleRun(root)
      if (!run || (await chatWorkerRunLiveness(run.sessionId, true)) !== 'exited') {
        return undefined
      }
      return () => {
        const now = idleRun(root)
        return now?.sessionId === run.sessionId && now.fence === run.fence
      }
    },
    releasedChat: async (root: string) => {
      const live = resolveLineageRunningSession({ getRecord: store.getConversation }, root)
      if (
        live.kind !== 'here' ||
        live.record.ownerObservation.claimStatus !== 'released' ||
        host.reads.agentRunning(live.sessionId)
      ) {
        return
      }
      // Opening a chat queues a write. Rule out ordinary stops on the reader pool first.
      const { sessionId } = live
      const result = await journalDatabase.readers.point({
        sessionId,
        operation: { kind: 'latest-stop' }
      })
      if (
        result.kind === 'latest-stop' &&
        result.stop?.event.reason === 'host-stop' &&
        result.stop.event.turnId &&
        !host.reads.agentRunning(sessionId)
      ) {
        return sessionId
      }
      return undefined
    }
  }
}

type SavedStop = {
  dispatchId: string
  root: string
  sessionId: string
  turnId: string
  presence: WorkerPresenceRow | null
  remote: boolean
}

export function reportSavedInterruption(
  { db, reportDeps }: { db: OrchestrationDb; reportDeps: WorkerTurnStopReportDeps },
  stop: SavedStop
) {
  const { dispatchId, root, sessionId, turnId, presence, remote } = stop
  if (!remote && (presence?.presence === 'resting' || presence?.presence === 'gone')) {
    return
  }
  if (remote) {
    if (presence?.fence === `interrupted:${sessionId}:${turnId}`) {
      return
    }
    const attachment = db.remoteAttachments.getRemoteDispatchAttachment(dispatchId)
    if (
      attachment?.state === 'ready' &&
      attachment.terminal_handle &&
      sessionIdFromStructuredWorkerIncarnation(attachment.process_incarnation) === root
    ) {
      reportChatWorkerStop(
        db,
        { kind: 'remote', attachment },
        attachment.terminal_handle,
        { sessionId, interruptedTurn: turnId },
        reportDeps
      )
    }
    return
  }
  const worker = chatWorkerDispatches(root, db).find((entry) => entry.dispatch.id === dispatchId)
  const state = db.workerDispatches.getWorkerDispatch(dispatchId)?.state
  if (worker && (state === undefined || state === 'ready')) {
    reportChatWorkerStop(
      db,
      { kind: 'local', dispatch: worker.dispatch },
      worker.from,
      { sessionId, interruptedTurn: turnId },
      reportDeps
    )
  }
}

export function pairedChatWorker(row: Record<string, unknown>) {
  if (typeof row.dispatch_id !== 'string' || typeof row.pane_key !== 'string') {
    return []
  }
  return [
    {
      dispatchId: row.dispatch_id,
      paneKey: row.pane_key,
      generation: typeof row.generation === 'number' ? row.generation : undefined,
      sessionId: sessionIdFromStructuredWorkerIncarnation(
        typeof row.process_incarnation === 'string' ? row.process_incarnation : null
      )
    }
  ]
}
