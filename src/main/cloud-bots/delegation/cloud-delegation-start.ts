// `worker-start --on cloud`: one worker Task sent to Orca Cloud as the signed-in user (DESIGN 4.4.7).
// Reserve locally, then PUT; the receipt is durable before the caller relies on it. The Task stays in
// this Orca's graph, held by its cloud placement until the stored outcome is settled here.
import { randomUUID } from 'node:crypto'
import type { z } from 'zod'
import type { WorkerStartParams } from '../../../shared/rpc-contract/orchestration/orchestration-worker-start-params'
import { isRepoOnCatalogHost } from '../../../shared/execution-host/execution-host'
import { isFolderRepo } from '../../../shared/repository/repo-kind'
import {
  PutDelegationAttemptRequest,
  type DelegationAttempt
} from '../../../shared/cloud-bots/bot-delegation-wire'
import { WIRE_VERSION } from '../../../shared/cloud-bots/cloud-bots-wire-primitives'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { RpcContext } from '../../runtime/rpc/core'
import { prepareWorkerStart } from '../../runtime/rpc/methods/orchestration/worker/worker-start-method'
import { remoteForwardKey } from '../../runtime/orchestration/federation/remote-owned/remote-forward-caller'
import { OrchestrationError } from '../../runtime/orchestration/orchestration-error'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { CloudDelegationError } from './cloud-delegation-client'
import {
  recordCloudDelegationAttempt,
  releaseRefusedCloudDelegation,
  reserveCloudDelegation
} from './cloud-delegation-records'
import { resolveDelegationSource } from './cloud-delegation-source'
import { refusalMessage } from './cloud-delegation-refusals'
import {
  DELEGATION_PHASE_TEXT,
  delegationPhase,
  lastDelegationAttempt
} from './cloud-delegation-phase'
import type { CloudDelegationService } from './cloud-delegation-service'
import {
  CLOUD_DELEGATION_SERVER_NAME,
  cloudDelegationDispatchId,
  cloudDelegationTaskId,
  delegationAttemptId,
  delegationRequestId
} from './cloud-delegation-ids'

type StartParams = z.infer<typeof WorkerStartParams>
type StartContext = Pick<
  RpcContext,
  'runtime' | 'orchestrationCompatibilityEvidence' | 'orchestrationCaller'
>

const NOTHING_STARTED = { effectsApplied: false } as const
/** The worker's own budget in Orca Cloud; the start itself answers once the attempt is accepted. */
const DEFAULT_MAX_RUNTIME_MS = 2 * 60 * 60 * 1000
/** The agent's default model there. */
const DEFAULT_MODEL = 'default'

export async function startCloudDelegation(
  runtime: OrcaRuntimeService,
  service: CloudDelegationService,
  params: StartParams,
  ctx: StartContext,
  callerRequestId: string | undefined
): Promise<unknown> {
  refuseUnsupportedPlacement(params)
  const client = service.host.client()
  if (!client) {
    throw new OrchestrationError(
      'cloud_unavailable',
      'Sign in to Orca Cloud on this computer to run a worker there. No effects were applied.',
      NOTHING_STARTED
    )
  }
  const repo = await runtime.showRepo(params.repo!)
  if (isFolderRepo(repo) || !isRepoOnCatalogHost(repo)) {
    throw new OrchestrationError(
      'cloud_placement_unsupported',
      `${repo.displayName} is ${isFolderRepo(repo) ? 'a folder, not a Git project' : 'on another host'}, so this computer can't name the commit Orca Cloud should start from. Delegate from the host that has the clone, or pick a Git project on this computer with --repo. No effects were applied.`,
      NOTHING_STARTED
    )
  }
  const source = await resolveDelegationSource({
    repoLabel: repo.displayName,
    slug: await runtime.getRepoSlug(params.repo!),
    ref: params.baseBranch,
    git: async (args) => (await gitExecFileAsync(args, { cwd: repo.path, timeout: 15_000 })).stdout
  })
  const environment = await service.host.environmentFor(source.slug)
  if (!environment) {
    throw new OrchestrationError(
      'cloud_environment_missing',
      `Your team has no Orca Cloud environment for ${source.slug} yet. Start it in Orca Cloud once (Orca makes one), or ask an admin to add it, then delegate again. No effects were applied.`,
      NOTHING_STARTED
    )
  }
  const { coordinator, bindRun, taskDeps, existingTask, withRun } = await prepareWorkerStart(
    params,
    ctx
  )
  const db = runtime.getOrchestrationDb()
  const { run } = bindRun()
  // An older CLI sends no request ID; the start still runs, but a retry cannot find it.
  const forward = remoteForwardKey(runtime, ctx, params.from, callerRequestId ?? randomUUID())
  if (!forward) {
    throw new OrchestrationError(
      'invalid_argument',
      'This start has no request key, so Orca cannot make its delegation retry-safe. No effects were applied.',
      NOTHING_STARTED
    )
  }
  const taskId = existingTask?.id ?? cloudDelegationTaskId(forward.key)
  const dispatchId = cloudDelegationDispatchId(forward.key)
  const attemptId = delegationAttemptId(dispatchId)
  const consumer = await service.consumer()
  const spec = existingTask?.spec ?? params.spec!
  const request = PutDelegationAttemptRequest.parse({
    v: WIRE_VERSION,
    requestId: delegationRequestId(attemptId, 'put'),
    consumer,
    consumerGeneration: run.consumer_generation,
    originRun: { runRef: run.id, taskRef: taskId },
    repo: { url: source.repoUrl, ref: source.commit },
    environment,
    machineSize: 'standard',
    agent: { id: 'claude', model: params.model ?? DEFAULT_MODEL },
    prompt: spec,
    maxRuntimeMs: DEFAULT_MAX_RUNTIME_MS
  })
  const { row, task, reserved } = reserveCloudDelegation(db, {
    runId: run.id,
    taskId,
    dispatchId,
    attemptId,
    requestKey: forward.key,
    consumer,
    consumerGeneration: run.consumer_generation,
    account: service.host.account(),
    request: JSON.stringify(request),
    agent: 'claude',
    retryOf: params.retryOf,
    create: existingTask
      ? undefined
      : {
          spec,
          taskTitle: params.taskTitle,
          deps: taskDeps,
          parentId: params.parent,
          createdByTerminalHandle: coordinator?.terminalHandle ?? undefined,
          createdByPaneKey: coordinator?.paneKey ?? undefined,
          createdByRunGeneration: run.consumer_generation
        }
  })
  // A same-key retry answers with what the first try recorded.
  let attempt: DelegationAttempt | null = lastDelegationAttempt(row)
  let pending: string | undefined
  if (row.state === 'reserving') {
    try {
      attempt = await client.put(attemptId, JSON.parse(row.request))
      recordCloudDelegationAttempt(db, dispatchId, attempt)
    } catch (error) {
      if (error instanceof CloudDelegationError && error.definitive) {
        releaseRefusedCloudDelegation(db, dispatchId, { createdByStart: reserved && !existingTask })
        throw new OrchestrationError('cloud_refused', refusalMessage(error, source), {
          ...NOTHING_STARTED,
          code: error.code
        })
      }
      // Unknown outcome: the reservation stands and the same PUT goes out until it is answered.
      pending = error instanceof Error ? error.message : String(error)
    }
  }
  service.kick()
  const phase = delegationPhase(attempt)
  return withRun({
    dispatchId,
    taskId: task.id,
    runId: run.id,
    runCreated: bindRun().created,
    attemptId,
    placement: 'orca-cloud',
    server: { name: CLOUD_DELEGATION_SERVER_NAME },
    state: attempt?.state ?? 'reserving',
    phase,
    input: { repo: source.slug, ref: source.ref, commit: source.commit },
    receipt: attempt
      ? { durable: true, acceptedAt: attempt.createdAt }
      : { durable: false, reason: pending ?? 'not confirmed yet' },
    next: attempt
      ? `${DELEGATION_PHASE_TEXT[phase]} Its result is stored in Orca Cloud and comes back to this Run as worker_done mail, even if this computer is offline when it finishes.`
      : 'Orca Cloud has not confirmed the worker yet. This Orca sends the same request again until it does; nothing runs twice.'
  })
}

function refuseUnsupportedPlacement(params: StartParams): void {
  const refuse = (why: string) => {
    throw new OrchestrationError(
      'cloud_placement_unsupported',
      `${why} No effects were applied.`,
      NOTHING_STARTED
    )
  }
  if (params.terminal) {
    refuse('--terminal names a terminal on this computer, so it cannot be used with --on cloud.')
  }
  if (params.worktree && !['new-child', 'new-top-level'].includes(params.worktree)) {
    refuse(
      `An Orca Cloud worker always gets a fresh workspace there; --worktree ${params.worktree} names one here. Omit --worktree, or run the worker on this computer.`
    )
  }
  if (params.agent && params.agent !== 'claude') {
    refuse(
      `Orca Cloud workers run Claude; --agent ${params.agent} can run here or on a paired server.`
    )
  }
  if (!params.repo) {
    refuse('--on cloud needs --repo naming the GitHub project the worker starts from.')
  }
}
