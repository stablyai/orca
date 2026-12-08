import type React from 'react'
import type {
  ChartScope,
  ChartShape,
  OrchestrationChartBlueprint
} from '../../../../../shared/orchestration/charts/chart-schema'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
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
  onSaveChart: (scope: ChartScope) => Promise<boolean>
  onConfirmStartTeam: (objective: string) => void
  onSetSetupState: (next: ChartSetupProgressState | null) => void
  onOpenLiveMapRun: (runId: string) => void
}

export function ChartPageOverlays({
  activeShape,
  blueprint,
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
  return (
    <>
      <NewChartDialog
        key={newDialogOpen ? `new-${activeShape}` : 'new-closed'}
        open={newDialogOpen}
        defaultShape={activeShape}
        onOpenChange={onNewDialogOpenChange}
        onCreateManual={(shape, name) => onApplyBlueprint(createEmptyChartBlueprint(shape, name))}
        onCreateWithAi={(shape) => {
          onSetShape(shape)
          onDescribeDialogOpenChange(true)
        }}
      />

      <OpenChartConfirmDialog
        targetChart={pendingOpenChart}
        currentName={blueprint.name}
        onCancel={onClearPendingOpenChart}
        onDiscardAndLoad={() => {
          if (pendingOpenChart) {
            onLoadSavedChart(pendingOpenChart)
            onClearPendingOpenChart()
          }
        }}
        onSaveAndLoad={() => {
          void onSaveChart(blueprint.scope).then((ok) => {
            if (ok && pendingOpenChart) {
              onLoadSavedChart(pendingOpenChart)
              onClearPendingOpenChart()
            }
          })
        }}
      />

      <DescribeChartDialog
        open={describeDialogOpen}
        shape={activeShape}
        target={rpcTarget}
        worktreeId={workspace?.workspaceId}
        onOpenChange={onDescribeDialogOpenChange}
        onDraftApplied={onApplyBlueprint}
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
