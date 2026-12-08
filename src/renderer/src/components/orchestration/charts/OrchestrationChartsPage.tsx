import type React from 'react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { validateChartBlueprint } from '../../../../../shared/orchestration/charts/chart-graph-validation'
import type { ChartRunSummary } from '../../../../../shared/orchestration/charts/chart-live-types'
import type {
  ChartScope,
  OrchestrationChartBlueprint
} from '../../../../../shared/orchestration/charts/chart-schema'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { useShallow } from 'zustand/react/shallow'
import { RailPage, RailPageBody } from '@/components/rail-page/RailPage'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { ChartCanvas } from './ChartCanvas'
import { ChartInspectorPanel } from './ChartInspectorPanel'
import { ChartLiveMapOverlay, createLiveSeatActionHandlers } from './ChartLiveMapOverlay'
import { ChartPageHeader } from './ChartPageHeader'
import { ChartPageOverlays } from './ChartPageOverlays'
import { ChartPresetsRail } from './ChartPresetsRail'
import { ChartYamlPane } from './ChartYamlPane'
import {
  resolveActiveChartWorkspace,
  rpcDeleteChart,
  rpcListChartRuns,
  rpcListCharts,
  rpcResolveDecisionGate,
  rpcSaveChart,
  rpcStartChart
} from './chart-rpc-client'
import { isActiveChartDirty, selectActiveChartDraft } from './chart-editor-draft-state'
import { useOrchestrationChartEditorStore } from './orchestration-chart-editor-store'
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
  const closeOrchestrationPage = useAppStore((s) => s.closeOrchestrationPage)
  const activeRunId = useAppStore((s) => s.activeOrchestrationRunId)
  const setActiveRunId = useAppStore((s) => s.setActiveOrchestrationRunId)
  const selectedChartId = useAppStore((s) => s.selectedOrchestrationChartId)
  const setSelectedChartId = useAppStore((s) => s.setSelectedOrchestrationChartId)
  const activeWorktreeId = useAppStore((s) => s.activeWorktreeId)
  const repos = useAppStore((s) => s.repos)
  const worktreesByRepo = useAppStore(selectWorktreesByRepo)
  const folderWorkspaces = useAppStore(selectFolderWorkspaces)
  const workspace = useMemo(
    () =>
      resolveActiveChartWorkspace({
        activeWorktreeId,
        repos,
        worktreesByRepo,
        folderWorkspaces
      }),
    [activeWorktreeId, folderWorkspaces, repos, worktreesByRepo]
  )
  const workspaceId = workspace?.workspaceId
  const workspaceTargetKind = workspace?.target.kind
  const workspaceEnvironmentId =
    workspace?.target.kind === 'environment' ? workspace.target.environmentId : undefined
  const rpcTarget = useMemo<RuntimeClientTarget>(
    () =>
      workspaceTargetKind === 'environment' && workspaceEnvironmentId
        ? { kind: 'environment', environmentId: workspaceEnvironmentId }
        : LOCAL_RPC_TARGET,
    [workspaceEnvironmentId, workspaceTargetKind]
  )

  const editor = useOrchestrationChartEditorStore(
    useShallow((s) => ({
      activeShape: s.activeShape,
      draftsByShape: s.draftsByShape,
      selectedSeatId: s.selectedSeatId,
      selectedEdgeId: s.selectedEdgeId,
      viewMode: s.viewMode,
      yamlOpen: s.yamlOpen,
      savedCharts: s.savedCharts,
      setupState: s.setupState,
      setShape: s.setShape,
      convertShape: s.convertShape,
      applyBlueprint: s.applyBlueprint,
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
  const [pendingOpenChart, setPendingOpenChart] = useState<OrchestrationChartBlueprint | null>(null)
  const [liveRuns, setLiveRuns] = useState<readonly ChartRunSummary[]>(fixtureRuns ?? [])
  const [rebindPromptSeatId, setRebindPromptSeatId] = useState<string | null>(null)

  const refreshSavedCharts = useCallback(async () => {
    try {
      const res = await rpcListCharts(rpcTarget, workspaceId)
      useOrchestrationChartEditorStore.getState().setSavedCharts(res.charts)
      if (selectedChartId) {
        const match = res.charts.find((c) => c.id === selectedChartId)
        if (match) {
          useOrchestrationChartEditorStore.getState().loadSavedChart(match)
        }
        setSelectedChartId(null)
      }
    } catch {
      // Offline/fixture fallback keeps local catalog unchanged.
    }
  }, [rpcTarget, selectedChartId, setSelectedChartId, workspaceId])

  const refreshLiveRuns = useCallback(async () => {
    if (fixtureRuns) {
      setLiveRuns(fixtureRuns)
      return
    }
    try {
      const res = await rpcListChartRuns(rpcTarget, 25)
      setLiveRuns(res.runs)
      if (!activeRunId && res.runs[0]) {
        setActiveRunId(res.runs[0].runId)
      }
    } catch {
      // Offline/fixture fallback keeps runs empty without toast spam.
    }
  }, [activeRunId, fixtureRuns, rpcTarget, setActiveRunId])

  useEffect(() => {
    if (activeView === 'orchestration') {
      void refreshSavedCharts()
      void refreshLiveRuns()
    }
  }, [activeView, refreshLiveRuns, refreshSavedCharts])

  const liveSub = useChartRunSubscription({
    enabled:
      !fixtureLiveSnapshot && activeView === 'orchestration' && isLiveMode && Boolean(activeRunId),
    target: rpcTarget,
    runId: activeRunId,
    initialSnapshot: fixtureLiveSnapshot ?? null
  })
  const liveSnapshot = fixtureLiveSnapshot ?? liveSub.snapshot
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

  const handleSave = async (scope: ChartScope): Promise<boolean> => {
    const nextBp: OrchestrationChartBlueprint = {
      ...blueprint,
      scope,
      projectId: scope === 'project' ? workspace?.projectId : undefined
    }
    try {
      const res = await rpcSaveChart(rpcTarget, nextBp, workspace?.workspaceId)
      editor.applyBlueprint(res.blueprint, { recordHistory: false, markSaved: true })
      await refreshSavedCharts()
      toast.success(t('orchestrationCharts.savedToast', 'Chart saved.'))
      return true
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
      return false
    }
  }

  const handleSelectSavedChart = (chart: OrchestrationChartBlueprint) => {
    if (isDirty) {
      setPendingOpenChart(chart)
      return
    }
    editor.loadSavedChart(chart)
  }

  const handleDeleteSavedChart = async (chart: OrchestrationChartBlueprint) => {
    try {
      await rpcDeleteChart(rpcTarget, {
        id: chart.id,
        slug: chart.slug,
        scope: chart.scope,
        worktreeId: workspace?.workspaceId
      })
      await refreshSavedCharts()
      toast.success(t('orchestrationCharts.deletedToast', 'Chart deleted.'))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    }
  }

  const handleConfirmStartTeam = async (objective: string) => {
    if (!workspace) {
      return
    }
    const controller = new AbortController()
    editor.setSetupState({
      active: true,
      minimized: false,
      chartName: blueprint.name,
      objective,
      seats: blueprint.seats.map((s) => ({
        seatId: s.id,
        role: s.role,
        agentId: s.agentId,
        status: 'waiting'
      })),
      abortController: controller
    })
    try {
      const result = await rpcStartChart(
        rpcTarget,
        { blueprint, worktreeId: workspace.workspaceId, objective },
        controller.signal
      )
      editor.setSetupState({
        active: false,
        minimized: false,
        runId: result.runId,
        chartName: result.blueprint.name,
        objective,
        seats: result.seats
      })
      setActiveRunId(result.runId)
      await refreshLiveRuns()
    } catch (error) {
      editor.setSetupState({
        active: false,
        minimized: false,
        chartName: blueprint.name,
        objective,
        seats: blueprint.seats.map((s) => ({
          seatId: s.id,
          role: s.role,
          agentId: s.agentId,
          status: 'failed',
          error: error instanceof Error ? error.message : String(error)
        })),
        error: error instanceof Error ? error.message : String(error)
      })
    }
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
          savedCharts={editor.savedCharts}
          isLiveMode={isLiveMode}
          onSelectChart={handleSelectSavedChart}
          onDeleteChart={(c) => void handleDeleteSavedChart(c)}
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
            onDropTemplate={(tpl, pos) => editor.addSeat(tpl, pos)}
            onRemoveSeat={editor.removeSeat}
            onRemoveEdge={editor.removeEdge}
            onUndo={editor.undo}
            onRedo={editor.redo}
            onJumpSeat={liveSeatHandlers.onJumpSeat}
            onRebindSeat={liveSeatHandlers.onRebindSeat}
            onPromoteSeat={liveSeatHandlers.onPromoteSeat}
            onResolveGate={(gateId, res) => {
              void rpcResolveDecisionGate(rpcTarget, gateId, res).then(() => refreshLiveRuns())
            }}
          />
        </div>

        {editor.yamlOpen ? (
          <ChartYamlPane
            blueprint={displayBlueprint}
            readOnly={isLiveMode}
            onApplyYaml={(bp) => editor.applyBlueprint(bp)}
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
        workspace={workspace}
        rpcTarget={rpcTarget}
        newDialogOpen={newDialogOpen}
        describeDialogOpen={describeDialogOpen}
        startDialogOpen={startDialogOpen}
        pendingOpenChart={pendingOpenChart}
        setupState={editor.setupState}
        onNewDialogOpenChange={setNewDialogOpen}
        onDescribeDialogOpenChange={setDescribeDialogOpen}
        onStartDialogOpenChange={setStartDialogOpen}
        onClearPendingOpenChart={() => setPendingOpenChart(null)}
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
