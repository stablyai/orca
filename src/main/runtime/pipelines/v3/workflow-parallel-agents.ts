import { readParallelAgentStop } from './workflow-parallel-agent-stop'
import { digestPipelineJson } from '../../../../shared/pipelines/v3/canonical-json'
import { pipelineV2Fingerprint } from '../../../../shared/pipelines/v2/pipeline-v2-fingerprint'
import type {
  PipelineV2Candidate,
  PipelineV2Invocation,
  PipelineV2Run
} from '../../../../shared/pipelines/v2/pipeline-v2-run-contracts'
import type { ParallelBranchResult } from '../../../../shared/pipelines/v3/pipeline-parallel-contracts'
import { pipelineInvocationDispatch } from '../../orchestration/db/runs/pipeline-run-authority'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { stopWorkerAndHelpers } from '../../rpc/methods/orchestration/worker/worker-stop'
import { pipelineCommit, pipelineSourceRevision } from '../pipeline-evidence'
import { pipelineV2LaunchEnvironment } from '../v2/pipeline-v2-native-launch'
import { pipelineV2ResponsePorts } from '../v2/pipeline-v2-response-ports'
import { pipelineV2ResponseDigest } from '../v2/pipeline-v2-response-observations'
import type { PipelineResourceWorkspace } from './pipeline-local-targets'
import { pipelineParallelWorkerDispatch } from './pipeline-parallel-dispatch'
import { blockedParallelBranch } from './pipeline-parallel-stage'
import type { ParallelAttempt, ParallelRunFence } from './pipeline-parallel-state'
import type { ParallelJournalPort } from './pipeline-parallel-store-port'
import {
  projectWorkflowModel,
  workflowModelPrompt,
  type NativeWorkflowModelStage
} from './workflow-model-plan'
import { modelVisitOutput, observeWorkflowModelOutput } from './workflow-model-response'
import { resolveWorkflowModelExecutor } from './workflow-model-runtime'
import type { LoadedWorkflowParallel } from './workflow-parallel-admission'

type AgentJob = {
  attempt: ParallelAttempt
  model: NativeWorkflowModelStage
  loaded: LoadedWorkflowParallel
  run: PipelineV2Run
  fence: ParallelRunFence
}

function invocationFor(job: AgentJob): PipelineV2Invocation {
  const { attempt, fence } = job
  const binding = attempt.agent
  return {
    id: attempt.selector.invocationId,
    visitId: attempt.selector.scope.visitId,
    stageId: attempt.pin.stageId,
    purpose: 'stage',
    state: binding ? 'running' : 'reserved',
    inputRevision: fence.inputRevision,
    sourceRevision: binding?.sourceRevision ?? fence.sourceRevision,
    discussionRevision: 0,
    ...(binding && { dispatchId: binding.dispatchId, session: binding.session }),
    ...(binding?.response?.candidate && { candidateId: binding.response.candidate.id })
  }
}

export function workflowParallelAgents(
  runtime: OrcaRuntimeService,
  journal: ParallelJournalPort,
  lookup: (id: string) => Promise<PipelineResourceWorkspace | undefined>
) {
  const db = () => runtime.getOrchestrationDb()
  const dispatchId = ({ run, attempt }: AgentJob) =>
    pipelineInvocationDispatch(db(), run.id, attempt.selector.invocationId)

  async function workspaceFor({ attempt }: AgentJob) {
    const pin = attempt.workspace
    const workspace = pin && (await lookup(pin.id))
    return workspace?.hostId === 'local' &&
      workspace.kind === 'git' &&
      workspace.instanceId === pin?.instanceId &&
      workspace.projectId === pin.projectId
      ? { ...workspace, hostId: 'local' as const }
      : undefined
  }

  function responsePorts(job: AgentJob, invocation: PipelineV2Invocation) {
    const { model, loaded } = job
    return pipelineV2ResponsePorts(runtime, {
      completion: model.resultMode !== 'json',
      decode: (value, observation) =>
        observeWorkflowModelOutput(
          {
            plan: loaded.envelope.body.plan,
            stage: model,
            runInput: loaded.binding.input,
            mixed: true,
            command: true
          },
          invocation,
          value,
          observation
        )
    })
  }

  async function observe(
    job: AgentJob,
    authorize?: () => Promise<boolean>
  ): Promise<ParallelBranchResult | undefined> {
    const { attempt, model, loaded, fence } = job
    const stopped = readParallelAgentStop(db(), job.attempt, dispatchId(job))
    if (stopped) {
      return stopped
    }
    const binding = attempt.agent
    if (!binding || binding.dispatchId !== dispatchId(job)) {
      return undefined
    }
    const invocation = invocationFor(job)
    const ports = responsePorts(job, invocation)
    const messageId = await ports.responseRequest!(invocation)
    if (!messageId) {
      return undefined
    }
    let response = binding.response
    if (!response) {
      if (!authorize || !(await authorize())) {
        return undefined
      }
      const observed = await ports.response!(invocation, messageId)
      if (
        !observed.observation ||
        !['completed', 'interrupted'].includes(observed.state) ||
        (observed.state === 'interrupted' && observed.observation.category === 'transport_unknown')
      ) {
        return undefined
      }
      const workspace = await workspaceFor(job)
      if (!workspace || !(await authorize())) {
        return undefined
      }
      const sourceRevision = await pipelineSourceRevision(workspace)
      const observation = { ...observed.observation, workflowResultSourceRevision: sourceRevision }
      let candidate: PipelineV2Candidate | undefined
      if (observed.state === 'completed') {
        const body = {
          visitId: invocation.visitId,
          invocationId: invocation.id,
          dispatchId: binding.dispatchId,
          sessionId: binding.session.sessionId,
          inputRevision: invocation.inputRevision,
          sourceRevision,
          discussionRevision: 0,
          result: observed.result,
          summary: observed.result.summary
        }
        const digest = pipelineV2Fingerprint(body)
        candidate = { ...body, id: `candidate:${digest}`, digest }
      }
      response = { observation, ...(candidate && { candidate }) }
      await journal.mutateAttempt(attempt.selector, { kind: 'observe', response }, fence)
    }
    const { observation, candidate } = response
    const target = await workspaceFor(job)
    if (
      !target ||
      (candidate && (await pipelineSourceRevision(target)) !== candidate.sourceRevision)
    ) {
      return undefined
    }
    if (observation.requestMessageId !== messageId) {
      throw new Error('pipeline_response_dispatch_conflict')
    }
    const bound = { ...invocation, ...(candidate && { candidateId: candidate.id }) }
    if (!(await ports.responseSettled!(bound, observation, candidate))) {
      if (!authorize || !(await authorize())) {
        return undefined
      }
      await ports.completeResponse!(bound, observation, candidate)
      if (!(await ports.responseSettled!(bound, observation, candidate))) {
        return undefined
      }
    }
    const digest = pipelineV2ResponseDigest(bound, observation, candidate)
    const evidence = [{ receiptId: `pipeline_response:${binding.dispatchId}:${digest}`, digest }]
    const usage = { agents: 1 }
    if (!candidate) {
      return { state: 'failed', evidence, usage }
    }
    return {
      state: 'complete',
      output:
        model.resultMode === 'json'
          ? modelVisitOutput(
              loaded.envelope.body.plan,
              model,
              bound,
              candidate.id,
              observation.rawResponse!
            ).output
          : {},
      evidence,
      usage
    }
  }

  return {
    observe,
    stop: async (job: AgentJob) => {
      const id = dispatchId(job)
      if (!id || (job.attempt.agent && job.attempt.agent.dispatchId !== id)) {
        throw new Error('pipeline_parallel_dispatch_unconfirmed')
      }
      const stop = await stopWorkerAndHelpers(runtime, id, undefined)
      if (
        stop.helperStopError ||
        stop.helpers?.some(({ outcome }) => !['stopped', 'already_finished'].includes(outcome))
      ) {
        throw new Error('pipeline_parallel_stop_unconfirmed')
      }
      return readParallelAgentStop(db(), job.attempt, dispatchId(job)) ?? observe(job)
    },
    start: async (
      job: AgentJob,
      authorize: () => Promise<boolean>
    ): Promise<ParallelBranchResult> => {
      const { attempt, model, run, fence, loaded } = job
      if (dispatchId(job)) {
        return { state: 'unknown', evidence: [], usage: null }
      }
      const workspace = await workspaceFor(job)
      const executor = loaded.binding.admission.effectiveExecutors[model.id]
      if (!workspace || !attempt.workspace) {
        return blockedParallelBranch('target_changed')
      }
      const sourceRevision = await pipelineSourceRevision(workspace)
      if (
        (attempt.workspace.ownership === 'owned'
          ? (await pipelineCommit(workspace.path)) !== attempt.workspace.sourceCommit
          : sourceRevision !== fence.sourceRevision) ||
        attempt.pin.stageDigest !== digestPipelineJson(model) ||
        attempt.pin.dependencyDigests.model !== digestPipelineJson(executor) ||
        attempt.pin.dependencyDigests.source !== fence.sourceRevision
      ) {
        return blockedParallelBranch('target_changed')
      }
      const resolved = await resolveWorkflowModelExecutor(
        pipelineV2LaunchEnvironment(runtime, { waitForCompleteCatalog: true }),
        model,
        workspace,
        executor
      )
      if (resolved.compatibilityKey !== executor.compatibilityKey) {
        return blockedParallelBranch('unsupported')
      }
      const launch = pipelineParallelWorkerDispatch(runtime, async () => {
        if (!(await authorize()) || (await pipelineSourceRevision(workspace)) !== sourceRevision) {
          throw new Error('pipeline_invocation_stale')
        }
      })
      await launch.start(
        attempt,
        attempt.workspace,
        {
          runId: run.id,
          workspace,
          invocation: { ...invocationFor(job), sourceRevision },
          executor,
          stage: projectWorkflowModel(model, { kind: 'finish' }, model.resultMode !== 'json')
        },
        workflowModelPrompt(loaded.envelope, model, attempt.pin.input),
        async ({ dispatchId, session }) => {
          await journal.mutateAttempt(
            attempt.selector,
            {
              kind: 'bind',
              agent: {
                dispatchId,
                session,
                sourceRevision,
                ...(model.acceptance.ownerGate && { ownerGate: true })
              }
            },
            fence
          )
        }
      )
      const current = await journal.receipt(attempt.selector)
      return (
        (current && (await observe({ ...job, attempt: current }, authorize))) ?? {
          state: 'unknown' as const,
          evidence: [],
          usage: null
        }
      )
    }
  }
}
