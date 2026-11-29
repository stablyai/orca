import { renderOrchestrationArgv, type OrchestrationAgentView } from '../agent-view'
import type { WorkerListRunScope } from './worker-list-run-scope'
import { isActionableOrchestrationFleetAttention } from '../../../shared/orchestration/fleet/orchestration-fleet-attention'
import {
  progressNoteAgeText,
  progressNoteText
} from '../../../shared/orchestration/progress-note-age'
import { formatPrCommentRelativeTime } from '../../../shared/source-control/review-comments/pr-comment-time'
import type {
  RemoteWorkerServer,
  WorkerListResult,
  WorkerProjection,
  WorkerShowResult
} from './worker-view-results'

type WorkerShowFields = {
  dispatchId: string
  taskId?: string
  runId?: string
  followUpOf?: string
  state: string
  stage: string
  liveness?: string
  activity?: string
  lastActivity?: string
  progress?: string
  /** The note's age at print time, e.g. `note from 15:01, 4m ago`. */
  progressAge?: string
  progressUpdatedAt?: string
  terminal?: string
  terminalState?: string
  handedOnTo?: string
  workspace?: string
  server?: string
  asOf?: string
  lastReport?: string
  note?: string
  attention?: string[]
  waitingOnHuman?: string
  lastError?: string
  autoReleaseAt?: string
  coordinatedFrom?: string
  continuation?: string
  next?: string
}

export const WORKER_SHOW_VIEW: OrchestrationAgentView<WorkerShowResult, WorkerShowFields> = {
  fields: (value) => {
    const wait = value.observation?.agentWait
    // A handed-on terminal's row is its follow-up's; its release state is not this worker's.
    const ownTerminal = value.handedOnTo ? null : value.terminalResource
    return {
      dispatchId: value.dispatch?.id ?? value.worker.dispatchId ?? 'unknown',
      taskId: value.dispatch?.taskId,
      runId: value.dispatch?.runId ?? value.projection?.runId,
      followUpOf: value.dispatch?.followUpOf ?? undefined,
      state: value.worker.state,
      stage: value.worker.stage,
      liveness: livenessField(value.projection),
      activity: knownActivity(value.projection),
      lastActivity: lastActivity(value.projection),
      progress: value.dispatch?.progressNote ?? undefined,
      progressAge: value.dispatch?.progressNote
        ? progressNoteAgeText(value.dispatch.progressUpdatedAt, Date.now())
        : undefined,
      progressUpdatedAt: value.dispatch?.progressUpdatedAt ?? undefined,
      // Handoff keeps the predecessor's recorded handle; that terminal is the follow-up's now.
      terminal: value.handedOnTo
        ? undefined
        : (value.worker.agentTerminalHandle ?? value.terminalResource?.terminalHandle ?? undefined),
      // The projection's accounting state matches worker-list; releaseState is the raw column.
      terminalState:
        value.projection?.resource?.terminalState ?? ownTerminal?.releaseState ?? undefined,
      handedOnTo: value.handedOnTo ?? undefined,
      workspace: value.projection?.workspace?.id ?? value.worker.worktreeId ?? undefined,
      server: value.server?.name,
      asOf: value.server?.asOf,
      lastReport: value.lastReport ?? undefined,
      note: value.server ? value.observation?.reason : undefined,
      attention: actionableAttention(value.projection),
      // Silence means checked and clear; an older host or unreadable pane never evaluated it.
      waitingOnHuman:
        value.observation === undefined || !('agentWait' in value.observation)
          ? 'unknown'
          : wait
            ? `${wait.reason ?? 'interactive prompt'} (via ${wait.source})`
            : undefined,
      lastError:
        value.worker.state === 'failed' &&
        // A paired server's record carries no terminal details.
        !value.server &&
        !value.worker.agentTerminalHandle &&
        !value.terminalResource
          ? `never started: ${value.worker.lastError ?? 'its start failed'}`
          : (value.worker.lastError ?? undefined),
      autoReleaseAt: value.autoReleaseAt ?? undefined,
      coordinatedFrom: value.coordinatedFrom ?? undefined,
      continuation: describeWorkerContinuation(value.projection?.continuation),
      next: value.projection ? renderOrchestrationArgv(value.projection.nextAction.argv) : undefined
    }
  }
}

// Orca's own stops, in words: a coordinator must not read them as the provider failing.
const CHAT_END_WORDS: Record<string, string> = {
  idle: 'idle',
  'account-switch': 'account switch',
  outgrown: 'replaced',
  restart: 'Orca restarted',
  unknown: 'reason unknown'
}

/** One line: the chat ended, its conversation did not, and how to give it more work. */
export function describeWorkerContinuation(
  continuation: WorkerProjection['continuation']
): string | undefined {
  if (!continuation) {
    return undefined
  }
  const command =
    continuation.followUp === 'planned' && continuation.argv
      ? renderOrchestrationArgv(continuation.argv)
      : undefined
  const ended = CHAT_END_WORDS[continuation.endReason] ?? CHAT_END_WORDS.unknown
  // Same reads as nothing; unknown is said, so the two never print alike.
  const account =
    continuation.accountAtLastLaunch === 'changed'
      ? '; account changed at its last launch'
      : continuation.accountAtLastLaunch === 'same'
        ? ''
        : '; account at its last launch not known'
  return [
    `history saved (chat ended: ${ended}${account})`,
    command
      ? `; to try giving it more work (the send still checks your Run access and its workspace): ${command}`
      : continuation.followUp === 'refused'
        ? '; Orca starts no follow-up for this Dispatch'
        : "; Orca couldn't read whether it starts a follow-up"
  ].join('')
}

type WorkerListRow = {
  dispatchId: string
  taskId: string
  state: string
  outcome?: string
  liveness?: string
  /** Set only for a working worker whose model has gone silent. */
  stalled?: string
  agent?: string
  terminal?: string
  terminalState?: string
  workspace?: string
  host?: string
  coordinatedFrom?: string
  asOf?: string
  attention?: string[]
  autoReleaseAt?: string
  continuation?: string
  next?: string
}

type WorkerListFields = {
  workers: WorkerListRow[]
  scope: WorkerListRunScope
  nextCursor?: string
  warnings?: string[]
}

type ScopedWorkerList = WorkerListResult & { scope: WorkerListRunScope }

export const WORKER_LIST_VIEW: OrchestrationAgentView<ScopedWorkerList, WorkerListFields> = {
  fields: (value) => ({
    workers: value.workers.map((worker) => {
      const projection = worker.projection
      return {
        dispatchId: worker.dispatchId,
        taskId: worker.taskId,
        state: worker.workerState,
        outcome:
          projection?.outcome && projection.outcome !== worker.workerState
            ? projection.outcome
            : undefined,
        liveness: projection?.liveness.verdict,
        stalled: modelWaitText(projection),
        agent: projection?.provider
          ? `${projection.provider.id}${projection.provider.model ? `/${projection.provider.model}` : ''}`
          : undefined,
        terminal: worker.agentTerminalHandle ?? undefined,
        terminalState: worker.terminalState ?? undefined,
        // Older runtimes send no projection; the terminal resource row still names both.
        workspace: projection?.workspace?.id ?? worker.resource?.worktreeId ?? undefined,
        host: projection?.host.id ?? remoteHost(worker.server),
        coordinatedFrom: worker.coordinatedFrom ?? undefined,
        asOf: worker.server?.asOf,
        attention: actionableAttention(projection),
        autoReleaseAt: projection?.autoReleaseAt ?? worker.resource?.autoReleaseAt ?? undefined,
        continuation: describeWorkerContinuation(projection?.continuation),
        next: projection
          ? renderOrchestrationArgv(projection.nextAction.argv)
          : olderHostReleaseNext(worker)
      }
    }),
    scope: value.scope,
    nextCursor: (value.page?.hasMore && value.page.nextCursor) || undefined,
    warnings: nonEmpty(workerListWarnings(value))
  }),
  // A host that did not answer leaves the inventory unconfirmed, not empty.
  failure: (value) => {
    const [first, ...rest] = value.partialHostErrors ?? []
    return first
      ? {
          code: 'worker_inventory_incomplete',
          message: `worker observations from ${[first, ...rest].map((error) => error.name).join(', ')} are incomplete (${first.code})`
        }
      : undefined
  }
}

/** A re-made pairing leaves the record, but its server no longer reports the worker here. */
export function remoteHost(server: RemoteWorkerServer | undefined): string | undefined {
  return server && (server.repaired ? `${server.name} (pairing re-made)` : server.name)
}

// Older runtimes send no projection and cannot close finished workers on their own.
function olderHostReleaseNext(worker: WorkerListResult['workers'][number]): string | undefined {
  return worker.terminalState === 'reclaimable' && !worker.resource?.autoReleaseAt
    ? renderOrchestrationArgv(['orchestration', 'worker-release', '--dispatch', worker.dispatchId])
    : undefined
}

function workerListWarnings(value: WorkerListResult): string[] {
  return [
    ...(value.warnings ?? []),
    ...(value.partialHostErrors ?? []).map(
      (error) =>
        `worker observations from ${error.name} (${error.environmentId}) are incomplete: ${error.code}; dispatches=${error.dispatchIds.join(',') || 'none'}`
    )
  ]
}

// Descriptive categories like root_completion or stale owe the coordinator nothing; --full keeps them.
function actionableAttention(
  projection: WorkerProjection | null | undefined
): string[] | undefined {
  return nonEmpty(projection?.attention?.categories.filter(isActionableOrchestrationFleetAttention))
}

function nonEmpty<T>(values: T[] | undefined): T[] | undefined {
  return values && values.length > 0 ? values : undefined
}

/** The note with its time and age, so an old note never reads as current activity. */
export function workerProgressText(value: WorkerShowResult): string | undefined {
  const note = value.dispatch?.progressNote
  return note
    ? progressNoteText({ note, updatedAt: value.dispatch?.progressUpdatedAt, now: Date.now() })
    : undefined
}

/** Name what could not be verified, so a lost host never reads like a stuck worker. */
function livenessField(projection: WorkerProjection | null | undefined): string | undefined {
  const liveness = projection?.liveness
  return liveness?.detail ? `${liveness.verdict} (${liveness.detail})` : liveness?.verdict
}

/** Only a live worker's activity is known; a finished turn is an idle agent, not finished work. A turn
 *  its own background tasks hold open is named for them, as last seen, even once its status is stale. */
function knownActivity(projection: WorkerProjection | null | undefined): string | undefined {
  const wait = projection?.stage.backgroundWait
  if (wait) {
    const [command, ...more] = wait.commands
    return `waiting on its background task${command ? ` \`${command}\`` : ''}${more.length ? ` (and ${more.length} more)` : ''}${sinceIso(wait.since)}`
  }
  const stalled = modelWaitText(projection)
  if (stalled) {
    return `working, but ${stalled}`
  }
  if (projection?.liveness.verdict !== 'live' || projection.stage.activity === 'unknown') {
    return undefined
  }
  return projection.stage.activity === 'done' ? 'idle' : projection.stage.activity
}

/** A non-exited working worker whose model has sent nothing past the model-wait limit. */
export function modelWaitText(projection: WorkerProjection | null | undefined): string | undefined {
  const wait = projection?.liveness.verdict !== 'exited' ? projection?.stage.modelWait : undefined
  if (!wait) {
    return undefined
  }
  const after = wait.toolReturnedAt === undefined ? '' : ' after its last tool call returned'
  return `no model output${sinceIso(wait.since)}${after} (likely stuck waiting on the model provider)`
}

function lastActivity(projection: WorkerProjection | null | undefined): string | undefined {
  // A stalled worker's last activity is the start of its silence, not its last status change.
  const at = projection?.stage.modelWait?.since ?? projection?.evidence?.lastObservedAt
  return knownActivity(projection) && typeof at === 'number'
    ? formatPrCommentRelativeTime(new Date(at).toISOString(), Date.now())
    : undefined
}

/** A relayed copy may carry a time no date can hold. */
function sinceIso(since: number): string {
  const date = new Date(since)
  return Number.isFinite(date.getTime()) ? ` since ${date.toISOString()}` : ''
}
