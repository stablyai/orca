import type React from 'react'
import { useMemo, useState } from 'react'
import { validateChartBlueprint } from '../../../../../shared/orchestration/charts/chart-graph-validation'
import type { ChartRunSummary } from '../../../../../shared/orchestration/charts/chart-live-types'
import type {
  ChartScope,
  ChartShape,
  OrchestrationChartBlueprint
} from '../../../../../shared/orchestration/charts/chart-schema'
import { serializeChartToYaml } from '../../../../../shared/orchestration/charts/chart-yaml-codec'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { useShallow } from '@/store/shallow'
import { RailPage, RailPageBody } from '@/components/rail-page/RailPage'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store/index'
import { ChartCanvas } from './ChartCanvas'
import { ChartInspectorPanel } from './ChartInspectorPanel'
import { ChartLiveMapOverlay, createLiveSeatActionHandlers } from './ChartLiveMapOverlay'
import { ChartPageHeader } from './ChartPageHeader'
import { ChartPageOverlays, type PendingChartReplacement } from './ChartPageOverlays'
import { ChartPresetsRail } from './ChartPresetsRail'
import { ChartYamlPane } from './ChartYamlPane'
import { resolveActiveChartWorkspace, type ActiveChartWorkspaceContext } from './chart-rpc-client'
import {
  isActiveChartDirty,
  isShapeDraftDirty,
  selectActiveChartDraft,
  type ChartYamlDraftEdit
} from './chart-editor-draft-state'
import { performChartSave, performChartStartTeam } from './chart-page-actions'
import { useOrchestrationChartEditorStore } from './orchestration-chart-editor-store'
import { useChartCatalog } from './use-chart-catalog'
import { useChartRunSubscription } from './use-chart-run-subscription'

const LOCAL_RPC_TARGET: RuntimeClientTarget = { kind: 'local' }

type OrchestrationChartsPageProps = {
  fixtureRuns?: readonly ChartRunSummary[]
  fixtureLiveSnapshot?: ReturnType<typeof useChartRunSubscription>['snapshot']
}

export default function OrchestrationChartsPage({
  fixtureRuns,
  fixtureLiveSnapshot
}: OrchestrationChartsPageProps): React.JSX.Element {
  const t = useTranslate()
  const activeView = useAppStore((s) => s.activeView)
  const closeOrchestrationPage = appStoreActions.closeOrchestrationPage
  const activeRunId = useAppStore((s) => s.activeOrchestrationRunId)
  const setActiveRunId = appStoreActions.setActiveOrchestrationRunId
  const selectedChartId = useAppStore((s) => s.selectedOrchestrationChartId)
  const setSelectedChartId = appStoreActions.setSelectedOrchestrationChartId
  const workspaceSummary = useAppStore(
    useShallow((s) => {
      const resolved = resolveActiveChartWorkspace(s)
      return {
        present: resolved !== null,
        workspaceId: resolved?.workspaceId ?? '',
        label: resolved?.label ?? '',
        path: resolved?.path ?? '',
        isGitRepo: resolved?.isGitRepo ?? false,
        projectId: resolved?.projectId ?? '',
        isRemote: resolved?.isRemote ?? false,
        targetKind: resolved?.target.kind ?? 'local',
        targetEnvironmentId:
          resolved?.target.kind === 'environment' ? resolved.target.environmentId : undefined
      }
    })
  )
  const workspace = useMemo<ActiveChartWorkspaceContext | null>(() => {
    if (!workspaceSummary.present) {
      return null
    }
    return {
      workspaceId: workspaceSummary.workspaceId,
      label: workspaceSummary.label,
      path: workspaceSummary.path,
      isGitRepo: workspaceSummary.isGitRepo,
      projectId: workspaceSummary.projectId,
      isRemote: workspaceSummary.isRemote,
      target:
        workspaceSummary.targetKind === 'environment' && workspaceSummary.targetEnvironmentId
          ? { kind: 'environment', environmentId: workspaceSummary.targetEnvironmentId }
          : LOCAL_RPC_TARGET
    }
  }, [workspaceSummary])
  const workspaceId = workspace?.workspaceId
  const rpcTarget = workspace?.target ?? LOCAL_RPC_TARGET

  const editor = useOrchestrationChartEditorStore(
    useShallow((s) => ({
      activeShape: s.activeShape,
      draftsByShape: s.draftsByShape,
      selectedSeatId: s.selectedSeatId,
      selectedEdgeId: s.selectedEdgeId,
      viewMode: s.viewMode,
      yamlOpen: s.yamlOpen,
      setupState: s.setupState,
      setShape: s.setShape,
      convertShape: s.convertShape,
      applyBlueprint: s.applyBlueprint,
      setYamlEdit: s.setYamlEdit,
      loadSavedChart: s.loadSavedChart,
      updateMeta: s.updateMeta,
      updateSeat: s.updateSeat,
      addSeat: s.addSeat,
      removeSeat: s.removeSeat,
      connectSeats: s.connectSeats,
      updateEdge: s.updateEdge,
      removeEdge: s.removeEdge,
      moveSeats: s.moveSeats,
      autoLayout: s.autoLayout,
      undo: s.undo,
      redo: s.redo,
      setSelection: s.setSelection,
      setViewMode: s.setViewMode,
      setYamlOpen: s.setYamlOpen,
      setSetupState: s.setSetupState
    }))
  )
  const activeDraft = selectActiveChartDraft(editor)
  const blueprint = activeDraft.blueprint
  const isDirty = isActiveChartDirty(editor)
  const isLiveMode = editor.viewMode === 'live'

  const [newDialogOpen, setNewDialogOpen] = useState(false)
  const [describeDialogOpen, setDescribeDialogOpen] = useState(false)
  const [startDialogOpen, setStartDialogOpen] = useState(false)
  const [pendingReplacement, setPendingReplacement] = useState<PendingChartReplacement | null>(null)
  const [rebindPromptSeatId, setRebindPromptSeatId] = useState<string | null>(null)

  const { savedCharts, liveRuns, refreshSavedCharts, refreshLiveRuns, deleteSavedChart } =
    useChartCatalog({
      activeView,
      rpcTarget,
      workspaceId,
      selectedChartId,
      setSelectedChartId,
      activeRunId,
      setActiveRunId,
      fixtureRuns,
      t
    })

  const liveSub = useChartRunSubscription({
    enabled:
      !fixtureLiveSnapshot && activeView === 'orchestration' && isLiveMode && Boolean(activeRunId),
    target: rpcTarget,
    runId: activeRunId,
    initialSnapshot: fixtureLiveSnapshot ?? null
  })
  const liveSnapshot = fixtureLiveSnapshot ?? liveSub.snapshot
  const liveSnapshotReady = Boolean(
    liveSnapshot && (!activeRunId || liveSnapshot.runId === activeRunId) && !liveSub.loading
  )
  const displayBlueprint = isLiveMode && liveSnapshot ? liveSnapshot.blueprint : blueprint
  const validation = useMemo(() => validateChartBlueprint(displayBlueprint), [displayBlueprint])

  const selectedSeat = useMemo(
    () => displayBlueprint.seats.find((s) => s.id === editor.selectedSeatId) ?? null,
    [displayBlueprint.seats, editor.selectedSeatId]
  )
  const selectedEdge = useMemo(
    () => displayBlueprint.edges.find((e) => e.id === editor.selectedEdgeId) ?? null,
    [displayBlueprint.edges, editor.selectedEdgeId]
  )

  const handleSave = (scope: ChartScope, targetShape?: ChartShape) =>
    performChartSave({
      rpcTarget,
      workspace,
      scope,
      targetShape: targetShape ?? editor.activeShape,
      refreshSavedCharts,
      t
    })

  const handleSelectSavedChart = (chart: OrchestrationChartBlueprint) => {
    if (isShapeDraftDirty(editor.draftsByShape[chart.shape])) {
      setPendingReplacement({ kind: 'open', blueprint: chart })
      return
    }
    editor.loadSavedChart(chart)
  }

  const handleApplyYaml = (
    nextBlueprint: OrchestrationChartBlueprint,
    nextYamlEdit: ChartYamlDraftEdit
  ) => {
    if (
      nextBlueprint.shape === editor.activeShape ||
      !isShapeDraftDirty(editor.draftsByShape[nextBlueprint.shape])
    ) {
      editor.applyBlueprint(nextBlueprint, { yamlEdit: nextYamlEdit })
      return
    }
    editor.setYamlEdit({
      base: serializeChartToYaml(blueprint),
      text: nextYamlEdit.text,
      errors: [],
      unapplied: true
    })
    setPendingReplacement({
      kind: 'apply-yaml',
      blueprint: nextBlueprint,
      yamlEdit: nextYamlEdit
    })
  }

  const handleConfirmStartTeam = async (objective: string) => {
    if (!workspace) {
      return
    }
    await performChartStartTeam({
      rpcTarget,
      workspace,
      blueprint,
      objective,
      setActiveRunId,
      refreshLiveRuns
    })
  }

  const liveSeatHandlers = useMemo(
    () =>
      createLiveSeatActionHandlers({
        target: rpcTarget,
        workspace,
        runId: activeRunId,
        onActionCompleted: () => void refreshLiveRuns(),
        onOpenRebind: (seatId) => setRebindPromptSeatId(seatId)
      }),
    [activeRunId, refreshLiveRuns, rpcTarget, workspace]
  )

  return (
    <RailPage>
      <ChartPageHeader
        chartName={displayBlueprint.name}
        isDirty={isDirty}
        activeShape={editor.activeShape}
        viewMode={editor.viewMode}
        yamlOpen={editor.yamlOpen}
        canUndo={activeDraft.past.length > 0}
        canRedo={activeDraft.future.length > 0}
        canSaveProject={Boolean(workspace) && !workspace?.isRemote}
        onClose={closeOrchestrationPage}
        onChangeName={(name) => editor.updateMeta({ name })}
        onChangeShape={editor.setShape}
        onConvertShape={() =>
          editor.convertShape(editor.activeShape === 'hierarchy' ? 'pipeline' : 'hierarchy')
        }
        onChangeViewMode={editor.setViewMode}
        onToggleYaml={() => editor.setYamlOpen(!editor.yamlOpen)}
        onUndo={editor.undo}
        onRedo={editor.redo}
        onAutoLayout={editor.autoLayout}
        onSave={(scope) => void handleSave(scope)}
        onOpenDescribeAi={() => setDescribeDialogOpen(true)}
        onOpenStartTeam={() => setStartDialogOpen(true)}
      />

      <RailPageBody className="min-h-0 flex-row overflow-hidden">
        <ChartPresetsRail
          activeShape={editor.activeShape}
          activeChartId={displayBlueprint.id}
          savedCharts={savedCharts}
          isLiveMode={isLiveMode}
          onSelectChart={handleSelectSavedChart}
          onDeleteChart={(c) => void deleteSavedChart(c)}
          onOpenNewChart={() => setNewDialogOpen(true)}
          onOpenDescribeAi={() => setDescribeDialogOpen(true)}
          onAddSeatTemplate={(tpl) => editor.addSeat(tpl)}
        />

        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          {isLiveMode ? (
            <ChartLiveMapOverlay
              target={rpcTarget}
              workspace={workspace}
              runs={liveRuns}
              activeRunId={activeRunId}
              snapshot={liveSnapshot}
              loading={liveSub.loading}
              error={liveSub.error}
              onSelectRunId={setActiveRunId}
              onRefreshRuns={() => void refreshLiveRuns()}
              onSelectSeat={(seatId) => editor.setSelection(seatId, null)}
              onActionCompleted={() => void refreshLiveRuns()}
              rebindSeatId={rebindPromptSeatId}
              onRebindSeatIdChange={setRebindPromptSeatId}
            />
          ) : null}

          <ChartCanvas
            blueprint={displayBlueprint}
            selectedSeatId={editor.selectedSeatId}
            selectedEdgeId={editor.selectedEdgeId}
            isLiveMode={isLiveMode}
            liveSnapshot={liveSnapshot}
            onSelect={editor.setSelection}
            onConnectSeats={editor.connectSeats}
            onMoveSeats={editor.moveSeats}
            onDropTemplate={editor.addSeat}
            onRemoveSeat={editor.removeSeat}
            onRemoveEdge={editor.removeEdge}
            onUndo={editor.undo}
            onRedo={editor.redo}
            onJumpSeat={liveSnapshotReady ? liveSeatHandlers.onJumpSeat : undefined}
            onRebindSeat={liveSnapshotReady ? liveSeatHandlers.onRebindSeat : undefined}
            onPromoteSeat={liveSnapshotReady ? liveSeatHandlers.onPromoteSeat : undefined}
            onResolveGate={liveSnapshotReady ? liveSeatHandlers.onResolveGate : undefined}
          />
        </div>

        {editor.yamlOpen ? (
          <ChartYamlPane
            blueprint={displayBlueprint}
            readOnly={isLiveMode}
            yamlEdit={isLiveMode ? null : activeDraft.yamlEdit}
            onYamlEditChange={editor.setYamlEdit}
            onApplyYaml={handleApplyYaml}
            onClose={() => editor.setYamlOpen(false)}
          />
        ) : null}

        <ChartInspectorPanel
          blueprint={displayBlueprint}
          selectedSeat={selectedSeat}
          selectedEdge={selectedEdge}
          workspace={workspace}
          validation={validation}
          isLiveMode={isLiveMode}
          onUpdateSeat={editor.updateSeat}
          onRemoveSeat={editor.removeSeat}
          onUpdateEdge={editor.updateEdge}
          onRemoveEdge={editor.removeEdge}
          onSelect={editor.setSelection}
        />
      </RailPageBody>

      <ChartPageOverlays
        activeShape={editor.activeShape}
        blueprint={blueprint}
        draftsByShape={editor.draftsByShape}
        workspace={workspace}
        rpcTarget={rpcTarget}
        newDialogOpen={newDialogOpen}
        describeDialogOpen={describeDialogOpen}
        startDialogOpen={startDialogOpen}
        pendingReplacement={pendingReplacement}
        setupState={editor.setupState}
        onNewDialogOpenChange={setNewDialogOpen}
        onDescribeDialogOpenChange={setDescribeDialogOpen}
        onStartDialogOpenChange={setStartDialogOpen}
        onClearPendingReplacement={() => setPendingReplacement(null)}
        onApplyBlueprint={editor.applyBlueprint}
        onSetShape={editor.setShape}
        onLoadSavedChart={editor.loadSavedChart}
        onSaveChart={handleSave}
        onConfirmStartTeam={(objective) => void handleConfirmStartTeam(objective)}
        onSetSetupState={editor.setSetupState}
        onOpenLiveMapRun={(runId) => {
          setActiveRunId(runId)
          editor.setViewMode('live')
        }}
      />
    </RailPage>
  )
}
