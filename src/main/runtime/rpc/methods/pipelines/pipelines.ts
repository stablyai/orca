import { defineMethod, InvalidArgumentError, notShared } from '../../core'
import { listRuntimePipelines } from '../../../pipelines/runtime-pipeline-catalog'
import { summarizePipelineCatalog } from '#shared/pipelines/pipeline-catalog'
import {
  remoteRpcContentBudget,
  remoteRpcResultExceedsContentBudget
} from '#shared/remote-runtime/rpc/remote-rpc-content-budget'
import {
  PipelineApprove,
  PipelineGateDecision,
  PipelineGateRemind,
  PipelineList,
  PipelineRun,
  PipelineRunId,
  PipelineShow,
  PipelineValidate
} from '#shared/rpc-contract/pipelines/pipeline-params'
import { withPipelineApproved } from '#shared/pipelines/pipeline-trust'
import { isPersonCaller } from '../orchestration/access/worker-approval-access'
import { updateStoreTrustedOrcaHooks } from '../../../client/mutate-trusted-orca-hooks'
import { runManualPipeline } from '../../../orchestration/pipelines/manual-pipeline'
import { pipelineRuns } from '../../../orchestration/pipelines/store/pipeline-store-client'
import { pipelineDriver } from '../../../orchestration/pipelines/pipeline-driver'

export const PIPELINE_METHODS = [
  defineMethod({
    name: 'pipelines.run',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: PipelineRun,
    handler: (params, { runtime }) => runManualPipeline(runtime, params)
  }),
  defineMethod({
    name: 'pipelines.runs',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: PipelineList,
    handler: async ({ repo }, { runtime }) => ({
      runs: await pipelineRuns(runtime.parts.orchestration.getOrchestrationDb()).listRuns(
        repo ? (await runtime.showRepo(repo)).id : null
      )
    })
  }),
  defineMethod({
    name: 'pipelines.status',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: PipelineRunId,
    handler: async ({ run }, { runtime, requestId }) => {
      const runs = pipelineRuns(runtime.parts.orchestration.getOrchestrationDb())
      const result = { run: await runs.requireRun(run), stages: await runs.stages(run) }
      if (remoteRpcResultExceedsContentBudget(result, remoteRpcContentBudget(requestId ?? ''))) {
        throw new InvalidArgumentError(
          'Pipeline status exceeds the RPC reply budget; inspect its Tasks and inbox separately.'
        )
      }
      return result
    }
  }),
  defineMethod({
    name: 'pipelines.cancel',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: PipelineRunId,
    handler: async ({ run }, { runtime }) => {
      const db = runtime.parts.orchestration.getOrchestrationDb()
      await pipelineDriver(runtime, db).cancel(run)
      return { run: await pipelineRuns(db).requireRun(run) }
    }
  }),
  defineMethod({
    name: 'pipelines.approve',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: PipelineApprove,
    handler: async ({ repo, id, hash, fullAccess }, context) => {
      const { runtime } = context
      if (context.plugin || !isPersonCaller(context)) {
        throw new InvalidArgumentError(
          'Pipeline trust requires an interactive Orca client; the CLI cannot grant trust'
        )
      }
      const selected = await runtime.showRepo(repo)
      const entry = (await listRuntimePipelines(runtime, repo)).pipelines.find(
        (pipeline) => pipeline.id === id
      )
      if (
        entry?.source !== 'repository' ||
        !entry.validation.valid ||
        entry.validation.hash !== hash
      ) {
        throw new InvalidArgumentError(
          'Pipeline changed while it was being reviewed; review the current definition again'
        )
      }
      const store = runtime.parts.host.requireStore()
      // Durable before success: a failed save rolls the approval back instead of losing it on restart.
      await updateStoreTrustedOrcaHooks(store, (current) =>
        withPipelineApproved(current, selected.id, id, hash, fullAccess)
      )
      return { approved: true, hash }
    }
  }),
  defineMethod({
    name: 'pipelines.gate',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: PipelineGateDecision,
    handler: async ({ run, stage, approve, note }, context) => {
      if (context.plugin || !isPersonCaller(context)) {
        throw new InvalidArgumentError(
          'A pipeline gate needs a person; answer it in Orca, not from the CLI or an agent'
        )
      }
      const db = context.runtime.parts.orchestration.getOrchestrationDb()
      await pipelineDriver(context.runtime, db).gates.decide(run, stage, approve, note?.trim())
      return { run: await pipelineRuns(db).requireRun(run) }
    }
  }),
  defineMethod({
    name: 'pipelines.gateRemind',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: PipelineGateRemind,
    handler: async ({ run }, { runtime }) => ({
      stages: await pipelineDriver(
        runtime,
        runtime.parts.orchestration.getOrchestrationDb()
      ).gates.remind(run)
    })
  }),
  defineMethod({
    name: 'pipelines.list',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: PipelineList,
    handler: async ({ repo }, { runtime, requestId }) => {
      const catalog = summarizePipelineCatalog(await listRuntimePipelines(runtime, repo))
      if (remoteRpcResultExceedsContentBudget(catalog, remoteRpcContentBudget(requestId ?? ''))) {
        throw new InvalidArgumentError(
          'Pipeline catalog exceeds the RPC reply budget; reduce the number or size of definitions.'
        )
      }
      return catalog
    }
  }),
  defineMethod({
    name: 'pipelines.show',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: PipelineShow,
    handler: async ({ repo, id }, { runtime }) => {
      const catalog = await listRuntimePipelines(runtime, repo)
      const pipeline = catalog.pipelines.find((entry) => entry.id === id)
      if (!pipeline) {
        throw new InvalidArgumentError(`Pipeline not found: ${id}`)
      }
      return { pipeline, warnings: catalog.warnings }
    }
  }),
  defineMethod({
    name: 'pipelines.validate',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: PipelineValidate,
    handler: async ({ content }) => {
      const { validatePipeline } = await import('#shared/pipelines/validate-pipeline')
      return validatePipeline(content)
    }
  })
]
