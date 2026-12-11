import React, { useRef, useState } from 'react'
import type {
  ChartScope,
  ChartShape,
  OrchestrationChartBlueprint
} from '../../../../../shared/orchestration/charts/chart-schema'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { ChartYamlDraftEdit, ShapeDraftState } from './chart-editor-draft-state'
import { DescribeChartDialog } from './DescribeChartDialog'
import { FloatingChartSetupCard } from './FloatingChartSetupCard'
import { NewChartDialog } from './NewChartDialog'
import { OpenChartConfirmDialog } from './OpenChartConfirmDialog'
import { StartTeamConfirmDialog } from './StartTeamConfirmDialog'
import type { ActiveChartWorkspaceContext, ChartSetupProgressState } from './chart-rpc-client'
import { createEmptyChartBlueprint } from './orchestration-chart-defaults'

export type PendingChartReplacement =
  | { kind: 'open'; blueprint: OrchestrationChartBlueprint }
  | {
      kind: 'apply-yaml'
      blueprint: OrchestrationChartBlueprint
      yamlEdit: ChartYamlDraftEdit
    }

type ChartPageOverlaysProps = {
  activeShape: ChartShape
  blueprint: OrchestrationChartBlueprint
  draftsByShape: Record<ChartShape, ShapeDraftState>
  workspace: ActiveChartWorkspaceContext | null
  rpcTarget: RuntimeClientTarget
  newDialogOpen: boolean
  describeDialogOpen: boolean
  startDialogOpen: boolean
  pendingReplacement: PendingChartReplacement | null
  setupState: ChartSetupProgressState | null
  onNewDialogOpenChange: (open: boolean) => void
  onDescribeDialogOpenChange: (open: boolean) => void
  onStartDialogOpenChange: (open: boolean) => void
  onClearPendingReplacement: () => void
  onApplyBlueprint: (
    next: OrchestrationChartBlueprint,
    options?: { yamlEdit?: ChartYamlDraftEdit | null }
  ) => void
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
  pendingReplacement,
  setupState,
  onNewDialogOpenChange,
  onDescribeDialogOpenChange,
  onStartDialogOpenChange,
  onClearPendingReplacement,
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
  const replacedBlueprint = pendingReplacement
    ? draftsByShape[pendingReplacement.blueprint.shape].blueprint
    : blueprint

  const cancelPendingOpen = () => {
    openOpTokenRef.current += 1
    onClearPendingReplacement()
  }

  const commitReplacement = (target: PendingChartReplacement) => {
    if (target.kind === 'apply-yaml') {
      onApplyBlueprint(target.blueprint, { yamlEdit: target.yamlEdit })
    } else {
      onLoadSavedChart(target.blueprint)
    }
    onClearPendingReplacement()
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
        targetChart={pendingReplacement?.blueprint ?? null}
        currentName={replacedBlueprint.name}
        onCancel={cancelPendingOpen}
        onDiscardAndLoad={() => {
          openOpTokenRef.current += 1
          if (pendingReplacement) {
            commitReplacement(pendingReplacement)
          }
        }}
        onSaveAndLoad={() => {
          const target = pendingReplacement
          if (!target) {
            return
          }
          const token = ++openOpTokenRef.current
          void onSaveChart(replacedBlueprint.scope, replacedBlueprint.shape).then((ok) => {
            if (!ok || openOpTokenRef.current !== token) {
              return
            }
            commitReplacement(target)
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
