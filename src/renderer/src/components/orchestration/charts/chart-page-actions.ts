import { toast } from 'sonner'
import type {
  ChartScope,
  ChartShape,
  OrchestrationChartBlueprint
} from '../../../../../shared/orchestration/charts/chart-schema'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { Translate } from '@/i18n/use-translate'
import { rpcSaveChart, rpcStartChart, type ActiveChartWorkspaceContext } from './chart-rpc-client'
import { hasUnappliedYamlBuffer } from './chart-editor-draft-state'
import { blueprintSignature } from './orchestration-chart-defaults'
import { useOrchestrationChartEditorStore } from './orchestration-chart-editor-store'

export async function performChartSave(args: {
  rpcTarget: RuntimeClientTarget
  workspace: ActiveChartWorkspaceContext | null
  scope: ChartScope
  targetShape: ChartShape
  refreshSavedCharts: () => Promise<void>
  t: Translate
}): Promise<boolean> {
  const store = useOrchestrationChartEditorStore.getState()
  const draft = store.draftsByShape[args.targetShape]
  if (hasUnappliedYamlBuffer(draft)) {
    toast.error(
      args.t(
        'orchestrationCharts.yaml.fixErrorsBeforeSave',
        'Fix YAML errors before saving this chart.'
      )
    )
    return false
  }
  const expectedRevision = draft.revision
  const nextBp: OrchestrationChartBlueprint = {
    ...draft.blueprint,
    scope: args.scope,
    projectId: args.scope === 'project' ? args.workspace?.projectId : undefined
  }
  const submittedSignature = blueprintSignature(nextBp)
  try {
    const res = await rpcSaveChart(args.rpcTarget, nextBp, args.workspace?.workspaceId)
    useOrchestrationChartEditorStore
      .getState()
      .reconcileSavedChart(args.targetShape, expectedRevision, submittedSignature, res.blueprint)
    await args.refreshSavedCharts()
    toast.success(args.t('orchestrationCharts.savedToast', 'Chart saved.'))
    return true
  } catch (error) {
    toast.error(error instanceof Error ? error.message : String(error))
    return false
  }
}

export async function performChartStartTeam(args: {
  rpcTarget: RuntimeClientTarget
  workspace: ActiveChartWorkspaceContext
  blueprint: OrchestrationChartBlueprint
  objective: string
  setActiveRunId: (runId: string | null) => void
  refreshLiveRuns: () => Promise<void>
}): Promise<void> {
  const controller = new AbortController()
  const setSetupState = useOrchestrationChartEditorStore.getState().setSetupState
  setSetupState({
    active: true,
    minimized: false,
    chartName: args.blueprint.name,
    objective: args.objective,
    seats: args.blueprint.seats.map((s) => ({
      seatId: s.id,
      role: s.role,
      agentId: s.agentId,
      status: 'waiting'
    })),
    abortController: controller
  })
  try {
    const result = await rpcStartChart(
      args.rpcTarget,
      {
        blueprint: args.blueprint,
        worktreeId: args.workspace.workspaceId,
        objective: args.objective
      },
      controller.signal
    )
    if (controller.signal.aborted) {
      return
    }
    const failedSeat = result.seats.find((s) => s.status === 'failed')
    useOrchestrationChartEditorStore.getState().setSetupState({
      active: false,
      minimized: false,
      runId: result.runId,
      chartName: result.blueprint.name,
      objective: args.objective,
      seats: result.seats,
      ...(failedSeat?.error ? { error: failedSeat.error } : {})
    })
    if (failedSeat) {
      toast.error(failedSeat.error ?? 'Failed to start team.')
    }
    args.setActiveRunId(result.runId)
    await args.refreshLiveRuns()
  } catch (error) {
    if (controller.signal.aborted) {
      return
    }
    const message = error instanceof Error ? error.message : String(error)
    useOrchestrationChartEditorStore.getState().setSetupState({
      active: false,
      minimized: false,
      chartName: args.blueprint.name,
      objective: args.objective,
      seats: args.blueprint.seats.map((s) => ({
        seatId: s.id,
        role: s.role,
        agentId: s.agentId,
        status: 'failed',
        error: message
      })),
      error: message
    })
    toast.error(message)
  }
}
