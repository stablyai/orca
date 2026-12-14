import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import type { ChartRunSummary } from '../../../../../shared/orchestration/charts/chart-live-types'
import type { OrchestrationChartBlueprint } from '../../../../../shared/orchestration/charts/chart-schema'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { Translate } from '@/i18n/use-translate'
import { rpcDeleteChart, rpcListChartRuns, rpcListCharts } from './chart-rpc-client'
import { useOrchestrationChartEditorStore } from './orchestration-chart-editor-store'

export function chartCatalogScopeKey(
  target: RuntimeClientTarget,
  workspaceId: string | undefined
): string {
  const targetKey = target.kind === 'environment' ? `env:${target.environmentId}` : 'local'
  return `${targetKey}::${workspaceId ?? ''}`
}

export function chartRunsScopeKey(target: RuntimeClientTarget): string {
  return target.kind === 'environment' ? `env:${target.environmentId}` : 'local'
}

const EMPTY_CHARTS: OrchestrationChartBlueprint[] = []
const EMPTY_RUNS: readonly ChartRunSummary[] = []

async function fetchCatalogSafely(
  target: RuntimeClientTarget,
  workspaceId: string | undefined
): Promise<OrchestrationChartBlueprint[] | null> {
  try {
    const res = await rpcListCharts(target, workspaceId)
    return res.charts
  } catch {
    // Offline/fixture fallback keeps local catalog unchanged.
    return null
  }
}

export function useChartCatalog(args: {
  activeView: string
  rpcTarget: RuntimeClientTarget
  workspaceId: string | undefined
  selectedChartId: string | null
  setSelectedChartId: (id: string | null) => void
  activeRunId: string | null
  setActiveRunId: (runId: string | null) => void
  fixtureRuns?: readonly ChartRunSummary[]
  t: Translate
}): {
  savedCharts: OrchestrationChartBlueprint[]
  liveRuns: readonly ChartRunSummary[]
  refreshSavedCharts: () => Promise<void>
  refreshLiveRuns: () => Promise<void>
  deleteSavedChart: (chart: OrchestrationChartBlueprint) => Promise<void>
} {
  const {
    activeView,
    rpcTarget,
    workspaceId,
    selectedChartId,
    setSelectedChartId,
    activeRunId,
    setActiveRunId,
    fixtureRuns,
    t
  } = args
  const catalogScopeKey = chartCatalogScopeKey(rpcTarget, workspaceId)
  const runsScopeKey = chartRunsScopeKey(rpcTarget)
  const storedCharts = useOrchestrationChartEditorStore((s) => s.savedCharts)
  const storedScopeKey = useOrchestrationChartEditorStore((s) => s.savedChartsScopeKey)
  const scopedSavedCharts = storedScopeKey === catalogScopeKey ? storedCharts : EMPTY_CHARTS

  const [liveRunsState, setLiveRunsState] = useState<{
    scopeKey: string
    runs: readonly ChartRunSummary[]
  }>(() => ({ scopeKey: runsScopeKey, runs: fixtureRuns ?? EMPTY_RUNS }))
  const liveRuns =
    fixtureRuns ?? (liveRunsState.scopeKey === runsScopeKey ? liveRunsState.runs : EMPTY_RUNS)

  const currentCatalogScopeRef = useRef(catalogScopeKey)
  const inFlightCatalogScopeRef = useRef<string | null>(null)
  const catalogTokenRef = useRef(0)
  const currentRunsScopeRef = useRef(runsScopeKey)
  const runsTokenRef = useRef(0)
  const selectedChartIdRef = useRef(selectedChartId)
  const activeRunIdRef = useRef(activeRunId)

  useEffect(() => {
    selectedChartIdRef.current = selectedChartId
  }, [selectedChartId])

  useEffect(() => {
    activeRunIdRef.current = activeRunId
  }, [activeRunId])

  useEffect(() => {
    currentCatalogScopeRef.current = catalogScopeKey
    inFlightCatalogScopeRef.current = null
    catalogTokenRef.current += 1
  }, [catalogScopeKey])

  useEffect(() => {
    const scopeChanged = currentRunsScopeRef.current !== runsScopeKey
    currentRunsScopeRef.current = runsScopeKey
    runsTokenRef.current += 1
    if (scopeChanged && activeRunIdRef.current !== null) {
      activeRunIdRef.current = null
      setActiveRunId(null)
    }
  }, [runsScopeKey, setActiveRunId])

  const refreshSavedCharts = useCallback(async () => {
    const reqScope = catalogScopeKey
    const reqTarget = rpcTarget
    const reqWorkspaceId = workspaceId
    if (currentCatalogScopeRef.current !== reqScope) {
      return
    }
    const token = ++catalogTokenRef.current
    inFlightCatalogScopeRef.current = reqScope
    const charts = await fetchCatalogSafely(reqTarget, reqWorkspaceId)
    if (catalogTokenRef.current === token) {
      inFlightCatalogScopeRef.current = null
    }
    if (
      !charts ||
      currentCatalogScopeRef.current !== reqScope ||
      catalogTokenRef.current !== token
    ) {
      return
    }
    const editorStore = useOrchestrationChartEditorStore.getState()
    editorStore.setSavedCharts(charts, reqScope)
    const pendingChartId = selectedChartIdRef.current
    if (pendingChartId) {
      const match = charts.find((c) => c.id === pendingChartId)
      if (match) {
        editorStore.loadSavedChart(match)
      }
      setSelectedChartId(null)
    }
  }, [catalogScopeKey, rpcTarget, setSelectedChartId, workspaceId])

  const refreshLiveRuns = useCallback(async () => {
    if (fixtureRuns) {
      return
    }
    const reqScope = runsScopeKey
    const reqTarget = rpcTarget
    if (currentRunsScopeRef.current !== reqScope) {
      return
    }
    const token = ++runsTokenRef.current
    try {
      const res = await rpcListChartRuns(reqTarget, 25)
      if (currentRunsScopeRef.current !== reqScope || runsTokenRef.current !== token) {
        return
      }
      setLiveRunsState({ scopeKey: reqScope, runs: res.runs })
      if (!activeRunIdRef.current && res.runs[0]) {
        setActiveRunId(res.runs[0].runId)
      }
    } catch {
      // Offline/fixture fallback keeps runs empty without toast spam.
    }
  }, [fixtureRuns, rpcTarget, runsScopeKey, setActiveRunId])

  useEffect(() => {
    if (activeView === 'orchestration') {
      void refreshSavedCharts()
      void refreshLiveRuns()
    }
  }, [activeView, refreshLiveRuns, refreshSavedCharts])

  useEffect(() => {
    if (activeView !== 'orchestration' || !selectedChartId) {
      return
    }
    const editorStore = useOrchestrationChartEditorStore.getState()
    if (editorStore.savedChartsScopeKey === catalogScopeKey) {
      const match = editorStore.savedCharts.find((c) => c.id === selectedChartId)
      if (match) {
        editorStore.loadSavedChart(match)
        setSelectedChartId(null)
        return
      }
    }
    if (inFlightCatalogScopeRef.current !== catalogScopeKey) {
      void refreshSavedCharts()
    }
  }, [activeView, catalogScopeKey, refreshSavedCharts, selectedChartId, setSelectedChartId])

  const deleteSavedChart = useCallback(
    async (chart: OrchestrationChartBlueprint) => {
      const reqScope = catalogScopeKey
      const reqTarget = rpcTarget
      const reqWorkspaceId = workspaceId
      if (
        useOrchestrationChartEditorStore.getState().savedChartsScopeKey !== reqScope ||
        currentCatalogScopeRef.current !== reqScope
      ) {
        return
      }
      try {
        await rpcDeleteChart(reqTarget, {
          id: chart.id,
          slug: chart.slug,
          scope: chart.scope,
          worktreeId: reqWorkspaceId
        })
        if (currentCatalogScopeRef.current === reqScope) {
          await refreshSavedCharts()
        }
        toast.success(t('orchestrationCharts.deletedToast', 'Chart deleted.'))
      } catch (error) {
        toast.error(error instanceof Error ? error.message : String(error))
      }
    },
    [catalogScopeKey, refreshSavedCharts, rpcTarget, t, workspaceId]
  )

  return {
    savedCharts: scopedSavedCharts,
    liveRuns,
    refreshSavedCharts,
    refreshLiveRuns,
    deleteSavedChart
  }
}
