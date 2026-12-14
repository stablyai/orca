import {
  ChartDraftParams,
  ChartRunListParams,
  ChartRunReadParams,
  ChartRunSubscribeParams
} from '../../../../../../shared/rpc-contract/orchestration/orchestration-charts-params'
import { buildChartRunSnapshot } from '../../../../orchestration/charts/chart-run-read-model'
import { subscribeChartRun } from '../../../../orchestration/charts/chart-run-subscription'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { generateOrchestrationChartDraft } from '../../../../../text-generation/requests/orchestration-chart-draft-request'
import type { RpcContext } from '../../../core'
import {
  defineOrchestrationMethod,
  defineOrchestrationStreamingMethod
} from '../access/orchestration-method-access'
import { isPersonCaller } from '../access/worker-approval-access'

let chartStreamSequence = 0

function requireChartLiveOwner({ ctx }: { ctx: RpcContext }): void {
  if (!isPersonCaller(ctx)) {
    throw new OrchestrationError(
      'owner_required',
      'Use Orca to draft orchestration charts with AI.'
    )
  }
}

export const ORCHESTRATION_CHART_LIVE_METHODS = [
  defineOrchestrationMethod({
    name: 'orchestration.chartDraft',
    permission: 'workspace',
    share: 'not-shared',
    access: { kind: 'localOnly', targets: {}, rule: requireChartLiveOwner },
    params: ChartDraftParams,
    handler: async (params, { runtime, signal }) =>
      generateOrchestrationChartDraft(
        {
          prompt: params.prompt,
          shape: params.shape,
          agentId: params.agentId,
          model: params.model,
          signal
        },
        {
          getSettings: () => runtime.requireStore().getSettings(),
          getAgentEnvResolvers: () => runtime.getCommitMessageAgentEnvironmentResolvers?.()
        }
      )
  }),
  defineOrchestrationMethod({
    name: 'orchestration.chartRunList',
    permission: 'workspace',
    share: 'not-shared',
    access: { kind: 'localOnly', targets: {} },
    params: ChartRunListParams,
    handler: (params, { runtime }) => ({
      runs: runtime.getOrchestrationDb().listChartBackedRuns(params.limit)
    })
  }),
  defineOrchestrationMethod({
    name: 'orchestration.chartRunRead',
    permission: 'workspace',
    share: 'not-shared',
    access: { kind: 'localOnly', targets: { runId: 'run' } },
    params: ChartRunReadParams,
    handler: (params, { runtime }) => {
      const snapshot = buildChartRunSnapshot(runtime, runtime.getOrchestrationDb(), params.runId)
      if (!snapshot) {
        throw new OrchestrationError(
          'not_found',
          `Chart-backed run "${params.runId}" was not found.`
        )
      }
      return { snapshot }
    }
  }),
  defineOrchestrationStreamingMethod({
    name: 'orchestration.chartRunSubscribe',
    permission: 'workspace',
    share: 'not-shared',
    access: { kind: 'localOnly', targets: { runId: 'run' } },
    params: ChartRunSubscribeParams,
    handler: ({ runId }, { runtime, signal, connectionId, requestId }, emit) => {
      if (!runtime.getOrchestrationDb().getRunBlueprint(runId)) {
        throw new OrchestrationError('not_found', `Chart-backed run "${runId}" was not found.`)
      }
      return new Promise<void>((resolve) => {
        if (signal?.aborted) {
          resolve()
          return
        }
        const key = `chart-run:${connectionId ?? 'local'}:${++chartStreamSequence}`
        const close = () => runtime.cleanupSubscription(key)
        let stop: (() => void) | undefined
        runtime.registerSubscriptionCleanup(
          key,
          () => {
            stop?.()
            signal?.removeEventListener('abort', close)
            emit({ type: 'end' })
            resolve()
          },
          connectionId,
          requestId
        )
        stop = subscribeChartRun(runtime, runId, emit, close)
        signal?.addEventListener('abort', close, { once: true })
        if (signal?.aborted) {
          close()
        }
      })
    }
  })
]
