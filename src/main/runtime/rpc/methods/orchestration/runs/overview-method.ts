import type { z } from 'zod'
import { defineOrchestrationMethod } from '../access/orchestration-method-access'
import { projectWorkerListFleet } from '../worker/fleet/worker-list-projection'
import { orchestrationReader } from '../../../../orchestration/db/reader-worker/orchestration-reader-client'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { RunRow } from '../../../../orchestration/db/orchestration-records'
import type { OrchestrationOverviewRows } from '../../../../orchestration/db/runs/orchestration-overview-rows'
import { currentRunCoordinatorOrcaSessionId } from '../../../../orchestration/db/runs/run-coordinator-orca-session'
import { workerStartOptionsLaunch } from '../../../../orchestration/workers/launch/worker-launch-observation'
import { coordinatorFacts, workerFacts, type LiveFacts } from './overview-session-facts'
import { OverviewParams } from '../../../../../../shared/rpc-contract/orchestration/orchestration-runs-params'
import { ORCA_SESSION_ADDRESS_PREFIX } from '../../../../../../shared/agent-session/identity/orca-session-address-prefix'
import type { FleetAgentStatusEvidence } from '../../../../../../shared/orchestration/fleet/orchestration-fleet-agent-status-evidence'
import { abbreviateOrchestrationText } from '../../../../../../shared/orchestration/orchestration-task-summary'
import { splitWorktreeIdForFilesystem } from '../../../../../../shared/worktree/id'
import type {
  OrchestrationOverview,
  OrchestrationOverviewCoordinator,
  OrchestrationOverviewSession,
  OrchestrationOverviewState,
  OrchestrationOverviewStateCounts,
  OrchestrationOverviewTaskStatus,
  OrchestrationOverviewWorker
} from '../../../../../../shared/orchestration/overview/orchestration-overview'

const RUN_LIMIT = 50
const WORKER_LIMIT = 200
const RECENT_WORKERS_PER_RUN = 5

export const ORCHESTRATION_OVERVIEW_METHOD = defineOrchestrationMethod({
  name: 'orchestration.overview',
  access: { kind: 'reads', targets: { run: 'run' }, collection: true },
  permission: 'workspace',
  share: 'not-shared',
  params: OverviewParams,
  handler: async (params, { runtime }) => readOrchestrationOverview(runtime, params)
})

async function readOrchestrationOverview(
  runtime: OrcaRuntimeService,
  params: z.infer<typeof OverviewParams>
): Promise<OrchestrationOverview> {
  const db = runtime.getOrchestrationDb()
  const rows = await orchestrationReader().read(db, 'orchestrationOverviewRows', {
    runId: params.run,
    activeOnly: params.activeOnly === true,
    runLimit: RUN_LIMIT,
    workerLimit: WORKER_LIMIT,
    recentPerRun: RECENT_WORKERS_PER_RUN
  })
  if (params.run && rows.runs.length === 0) {
    throw new OrchestrationError('run_not_found', `Run ${params.run} was not found.`)
  }
  const fleet = await projectWorkerListFleet(runtime, rows.workers, {
    limit: Math.max(rows.workers.length, 1),
    completeProjection: true,
    observeOnly: true,
    attentionInputs: rows.attention
  })
  const statusByPane = new Map(
    runtime
      .getOrchestrationFleetAgentStatusSnapshot()
      .map((status) => [status.activity.paneKey, status])
  )
  const unread = new Map(rows.unread.map((row) => [row.mailbox, row.count]))
  const details = new Map(rows.workerDetails.map((detail) => [detail.dispatchId, detail]))
  const workerRows = new Map(rows.workers.map((row) => [row.dispatchId, row]))
  const workers = await Promise.all(
    fleet.workers.map(async (projection) => {
      const row = workerRows.get(projection.dispatchId)
      const detail = details.get(projection.dispatchId)
      const launch = detail?.startOptions ? workerStartOptionsLaunch(detail.startOptions) : null
      const facts = await workerFacts(
        runtime,
        db,
        projection,
        {
          handle: row?.agentTerminalHandle ?? null,
          orcaSessionId: detail?.orcaSessionId ?? null
        },
        launch
      )
      const workspace = projection.workspace?.id ?? row?.worktreeId ?? null
      const question = rows.questions.find((q) => q.dispatchId === projection.dispatchId)
      const worker: OrchestrationOverviewWorker = {
        role: 'worker',
        dispatchId: projection.dispatchId,
        taskId: projection.taskId,
        taskTitle: detail?.taskTitle ?? null,
        sessionId: sessionAddress(detail?.orcaSessionId),
        handle: row?.agentTerminalHandle ?? null,
        workspace,
        worktreePath: workspace
          ? (splitWorktreeIdForFilesystem(workspace)?.worktreePath ?? null)
          : null,
        host: projection.host.kind === 'local' ? 'local' : projection.host.id,
        liveness: projection.liveness.verdict,
        ...withMail(facts, unread.get(`dispatch:${projection.dispatchId}`) ?? 0, question)
      }
      return { runId: projection.runId, worker }
    })
  )
  const runs = await Promise.all(
    rows.runs.map(async ({ run, active }) => ({
      runId: run.id,
      objective: run.objective,
      status: active ? ('active' as const) : ('idle' as const),
      coordinator: await coordinatorOf(runtime, db, run, statusByPane, unread, rows.questions),
      tasks: taskCounts(rows.taskCounts, run.id),
      workers: workers.filter((entry) => entry.runId === run.id).map((entry) => entry.worker)
    }))
  )
  const sessions = [...runs.map((run) => run.coordinator), ...workers.map((entry) => entry.worker)]
  const truncated = [
    rows.moreRuns
      ? `Showing the newest ${RUN_LIMIT} active Runs; narrow with --run <run_id>.`
      : null,
    rows.moreWorkers
      ? `Showing the newest ${WORKER_LIMIT} workers; narrow with --run <run_id> or --active-only.`
      : null
  ].filter((line) => line !== null)
  return {
    summary: {
      activeRuns: runs.filter((run) => run.status === 'active').length,
      coordinators: countStates(runs.map((run) => run.coordinator.state)),
      workers: countStates(workers.map((entry) => entry.worker.state)),
      queuedBehindPrompt: sessions.reduce((sum, s) => sum + s.queuedBehindPromptCount, 0)
    },
    runs,
    ...(truncated.length ? { truncated: truncated.join(' ') } : {})
  }
}

async function coordinatorOf(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  run: RunRow,
  statusByPane: ReadonlyMap<string, FleetAgentStatusEvidence>,
  unread: ReadonlyMap<string, number>,
  questions: OrchestrationOverviewRows['questions']
): Promise<OrchestrationOverviewCoordinator> {
  return {
    role: 'coordinator',
    sessionId: sessionAddress(currentRunCoordinatorOrcaSessionId(run)),
    handle: run.coordinator_handle,
    ...withMail(
      await coordinatorFacts(runtime, db, run, statusByPane),
      unread.get(`run:${run.id}`) ?? 0,
      questions.find((q) => q.recipient === `run:${run.id}`)
    )
  }
}

function withMail(
  facts: LiveFacts,
  unreadMessages: number,
  question: OrchestrationOverviewRows['questions'][number] | undefined
): Omit<OrchestrationOverviewSession, 'sessionId' | 'handle'> {
  return {
    ...facts,
    pendingQuestion: question ? abbreviateOrchestrationText(question.text) : null,
    pendingQuestionId: question?.id ?? null,
    unreadMessages,
    queuedBehindPromptCount: facts.state === 'blocked_on_prompt' ? unreadMessages : 0
  }
}

function taskCounts(
  counts: OrchestrationOverviewRows['taskCounts'],
  runId: string
): Record<OrchestrationOverviewTaskStatus, number> {
  const count = (status: OrchestrationOverviewTaskStatus) =>
    counts.find((row) => row.runId === runId && row.status === status)?.count ?? 0
  return {
    pending: count('pending'),
    ready: count('ready'),
    dispatched: count('dispatched'),
    completed: count('completed'),
    failed: count('failed'),
    blocked: count('blocked')
  }
}

function countStates(states: OrchestrationOverviewState[]): OrchestrationOverviewStateCounts {
  const count = (state: OrchestrationOverviewState) => states.filter((s) => s === state).length
  return {
    working: count('working'),
    idle: count('idle'),
    blocked_on_prompt: count('blocked_on_prompt'),
    error: count('error'),
    stopped: count('stopped'),
    unknown: count('unknown')
  }
}

function sessionAddress(orcaSessionId: string | null | undefined): string | null {
  return orcaSessionId ? `${ORCA_SESSION_ADDRESS_PREFIX}${orcaSessionId}` : null
}
