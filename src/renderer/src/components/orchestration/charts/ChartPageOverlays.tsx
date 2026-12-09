import React, { useRef, useState } from 'react'
import type {
  ChartScope,
  ChartShape,
  OrchestrationChartBlueprint
} from '../../../../../shared/orchestration/charts/chart-schema'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { ShapeDraftState } from './chart-editor-draft-state'
import { DescribeChartDialog } from './DescribeChartDialog'
import { FloatingChartSetupCard } from './FloatingChartSetupCard'
import { NewChartDialog } from './NewChartDialog'
import { OpenChartConfirmDialog } from './OpenChartConfirmDialog'
import { StartTeamConfirmDialog } from './StartTeamConfirmDialog'
import type { ActiveChartWorkspaceContext, ChartSetupProgressState } from './chart-rpc-client'
import { createEmptyChartBlueprint } from './orchestration-chart-defaults'

type ChartPageOverlaysProps = {
  activeShape: ChartShape
  blueprint: OrchestrationChartBlueprint
  draftsByShape: Record<ChartShape, ShapeDraftState>
  workspace: ActiveChartWorkspaceContext | null
  rpcTarget: RuntimeClientTarget
  newDialogOpen: boolean
  describeDialogOpen: boolean
  startDialogOpen: boolean
  pendingOpenChart: OrchestrationChartBlueprint | null
  setupState: ChartSetupProgressState | null
  onNewDialogOpenChange: (open: boolean) => void
  onDescribeDialogOpenChange: (open: boolean) => void
  onStartDialogOpenChange: (open: boolean) => void
  onClearPendingOpenChart: () => void
  onApplyBlueprint: (next: OrchestrationChartBlueprint) => void
  onSetShape: (shape: ChartShape) => void
  onLoadSavedChart: (blueprint: OrchestrationChartBlueprint) => void
  onSaveChart: (scope: ChartScope, shape?: ChartShape) => Promise<boolean>
  onConfirmStartTeam: (objective: string) => void
  onSetSetupState: (next: ChartSetupProgressState | null) => void
  onOpenLiveMapRun: (runId: string) => void
}

export function ChartPageOverlays({
  activeShape,
  blueprint,
  draftsByShape,
  workspace,
  rpcTarget,
  newDialogOpen,
  describeDialogOpen,
  startDialogOpen,
  pendingOpenChart,
  setupState,
  onNewDialogOpenChange,
  onDescribeDialogOpenChange,
  onStartDialogOpenChange,
  onClearPendingOpenChart,
  onApplyBlueprint,
  onSetShape,
  onLoadSavedChart,
  onSaveChart,
  onConfirmStartTeam,
  onSetSetupState,
  onOpenLiveMapRun
}: ChartPageOverlaysProps): React.JSX.Element {
  const [pendingAiName, setPendingAiName] = useState<string>('')
  const openOpTokenRef = useRef(0)
  const replacedBlueprint = pendingOpenChart
    ? draftsByShape[pendingOpenChart.shape].blueprint
    : blueprint

  const cancelPendingOpen = () => {
    openOpTokenRef.current += 1
    onClearPendingOpenChart()
  }

  return (
    <>
      <NewChartDialog
        key={newDialogOpen ? `new-${activeShape}` : 'new-closed'}
        open={newDialogOpen}
        defaultShape={activeShape}
        onOpenChange={onNewDialogOpenChange}
        onCreateManual={(shape, name) => onApplyBlueprint(createEmptyChartBlueprint(shape, name))}
        onCreateWithAi={(shape, name) => {
          setPendingAiName(name)
          onSetShape(shape)
          onDescribeDialogOpenChange(true)
        }}
      />

      <OpenChartConfirmDialog
        targetChart={pendingOpenChart}
        currentName={replacedBlueprint.name}
        onCancel={cancelPendingOpen}
        onDiscardAndLoad={() => {
          openOpTokenRef.current += 1
          if (pendingOpenChart) {
            onLoadSavedChart(pendingOpenChart)
            onClearPendingOpenChart()
          }
        }}
        onSaveAndLoad={() => {
          const targetChart = pendingOpenChart
          if (!targetChart) {
            return
          }
          const token = ++openOpTokenRef.current
          void onSaveChart(replacedBlueprint.scope, replacedBlueprint.shape).then((ok) => {
            if (!ok || openOpTokenRef.current !== token) {
              return
            }
            onLoadSavedChart(targetChart)
            onClearPendingOpenChart()
          })
        }}
      />

      <DescribeChartDialog
        open={describeDialogOpen}
        shape={activeShape}
        initialName={pendingAiName}
        target={rpcTarget}
        worktreeId={workspace?.workspaceId}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) {
            setPendingAiName('')
          }
          onDescribeDialogOpenChange(nextOpen)
        }}
        onDraftApplied={(nextBlueprint) => {
          setPendingAiName('')
          onApplyBlueprint(nextBlueprint)
        }}
      />

      <StartTeamConfirmDialog
        key={startDialogOpen ? `start-${blueprint.id}-${blueprint.name}` : 'start-closed'}
        open={startDialogOpen}
        blueprint={blueprint}
        workspace={workspace}
        onOpenChange={onStartDialogOpenChange}
        onConfirmStart={onConfirmStartTeam}
      />

      {setupState ? (
        <FloatingChartSetupCard
          setup={setupState}
          onToggleMinimize={() =>
            onSetSetupState({ ...setupState, minimized: !setupState.minimized })
          }
          onStop={() => {
            setupState.abortController?.abort()
            onSetSetupState(null)
          }}
          onOpenLiveMap={(runId) => {
            onOpenLiveMapRun(runId)
            onSetSetupState(null)
          }}
          onDismiss={() => onSetSetupState(null)}
        />
      ) : null}
    </>
  )
}
