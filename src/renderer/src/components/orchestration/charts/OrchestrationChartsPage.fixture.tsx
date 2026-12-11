import type React from 'react'
import type {
  ChartRunSnapshot,
  ChartRunSummary
} from '../../../../../shared/orchestration/charts/chart-live-types'
import type { OrchestrationChartBlueprint } from '../../../../../shared/orchestration/charts/chart-schema'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { useAppStore } from '@/store/index'
import { autoLayoutChartBlueprint } from './chart-auto-layout'
import { makeInitialChartDraft } from './chart-editor-draft-state'
import { createDefaultChartBlueprint } from './orchestration-chart-defaults'
import { useOrchestrationChartEditorStore } from './orchestration-chart-editor-store'
import OrchestrationChartsPage from './OrchestrationChartsPage'
import { chartCatalogScopeKey } from './use-chart-catalog'

const NOW_ISO = '2026-12-08T21:30:00.000Z'

const SAVED_HIERARCHY = createDefaultChartBlueprint('hierarchy', 'Platform Org')
const SAVED_PIPELINE = createDefaultChartBlueprint('pipeline', 'PR Delivery Pipeline')

const LIVE_PIPELINE_BLUEPRINT: OrchestrationChartBlueprint = autoLayoutChartBlueprint({
  ...SAVED_PIPELINE,
  id: 'chart_live_pipe',
  name: 'PR Delivery Pipeline'
})

const FIXTURE_RUNS: ChartRunSummary[] = [
  {
    runId: 'run_fixture_1',
    chartId: LIVE_PIPELINE_BLUEPRINT.id,
    chartName: LIVE_PIPELINE_BLUEPRINT.name,
    shape: 'pipeline',
    objective: 'Ship OAuth token refresh fix with regression coverage',
    createdAt: NOW_ISO,
    updatedAt: NOW_ISO,
    activeSeatCount: 2,
    refusalCount: 1
  }
]

const FIXTURE_LIVE_SNAPSHOT: ChartRunSnapshot = {
  revision: 4,
  runId: 'run_fixture_1',
  objective: 'Ship OAuth token refresh fix with regression coverage',
  blueprint: LIVE_PIPELINE_BLUEPRINT,
  seats: [
    {
      seatId: 'planner',
      role: 'Planner',
      agentId: 'claude',
      status: 'done',
      taskId: 'task_plan',
      dispatchId: 'ctx_plan',
      agentHandle: 'orca_session_id:chat_plan',
      orcaSessionId: 'chat_plan',
      progressNote: 'Plan approved: update tokenRefresh.ts and add Vitest coverage.',
      pendingApprovalsCount: 0,
      openTarget: { kind: 'chat', sessionId: 'chat_plan', worktreeId: 'wt_fixture' }
    },
    {
      seatId: 'builder',
      role: 'Builder',
      agentId: 'codex',
      status: 'running',
      taskId: 'task_build',
      dispatchId: 'ctx_build',
      agentHandle: 'term_build',
      progressNote: 'Running tc:node and vitest after retry feedback…',
      pendingApprovalsCount: 0,
      openTarget: { kind: 'terminal', handle: 'term_build' }
    },
    {
      seatId: 'reviewer',
      role: 'Reviewer',
      agentId: 'claude',
      status: 'needs_you',
      taskId: 'task_rev',
      dispatchId: 'ctx_rev',
      agentHandle: 'orca_session_id:chat_rev',
      orcaSessionId: 'chat_rev',
      progressNote: 'Escalated after 1 reject round.',
      pendingApprovalsCount: 0,
      pendingGateId: 'gate_escalation_1',
      openTarget: { kind: 'chat', sessionId: 'chat_rev', worktreeId: 'wt_fixture' }
    }
  ],
  edges: [
    {
      edgeId: 'e_plan_build',
      activePulse: false,
      rejectCount: 0,
      quarantined: false
    },
    {
      edgeId: 'e_build_rev',
      activePulse: true,
      lastHopAt: NOW_ISO,
      rejectCount: 1,
      maxRejectRounds: 2,
      escalatedGateId: 'gate_escalation_1',
      quarantined: true
    }
  ],
  refusals: [
    {
      id: 'ref_1',
      runId: 'run_fixture_1',
      fromSeatId: 'builder',
      toSeatId: 'reviewer',
      fromHandle: 'term_build',
      toHandle: 'orca_session_id:chat_rev',
      attemptedAction: 'orchestration.send',
      expectedRoute: 'Use direct manager or complete assigned task',
      reason: 'Seat "builder" cannot directly message non-adjacent seat without completing stage.',
      createdAt: NOW_ISO
    }
  ],
  createdAt: NOW_ISO,
  updatedAt: NOW_ISO
}

function resetEditorFixture(
  patch: Partial<ReturnType<typeof useOrchestrationChartEditorStore.getState>>
) {
  useAppStore.setState({
    activeView: 'orchestration',
    activeOrchestrationRunId: 'run_fixture_1'
  })
  useOrchestrationChartEditorStore.setState({
    activeShape: 'hierarchy',
    draftsByShape: {
      hierarchy: makeInitialChartDraft('hierarchy'),
      pipeline: makeInitialChartDraft('pipeline')
    },
    savedCharts: [SAVED_HIERARCHY, SAVED_PIPELINE],
    savedChartsScopeKey: chartCatalogScopeKey({ kind: 'local' }, undefined),
    selectedSeatId: null,
    selectedEdgeId: null,
    viewMode: 'edit',
    yamlOpen: false,
    setupState: null,
    ...patch
  })
}

function FixtureFrame({ children }: { children: React.ReactNode }): React.JSX.Element {
  return (
    <div className="flex h-[760px] w-full flex-col bg-background text-foreground">{children}</div>
  )
}

export const hierarchyBuilder = defineFixture({
  width: 1280,
  setup: () =>
    resetEditorFixture({
      activeShape: 'hierarchy',
      selectedSeatId: 'implementer',
      viewMode: 'edit',
      yamlOpen: false
    }),
  render: () => (
    <FixtureFrame>
      <OrchestrationChartsPage />
    </FixtureFrame>
  )
})

export const pipelineBuilder = defineFixture({
  width: 1280,
  setup: () =>
    resetEditorFixture({
      activeShape: 'pipeline',
      selectedEdgeId: 'e_build_rev',
      viewMode: 'edit',
      yamlOpen: true
    }),
  render: () => (
    <FixtureFrame>
      <OrchestrationChartsPage />
    </FixtureFrame>
  )
})

export const liveTeamMap = defineFixture({
  width: 1280,
  setup: () =>
    resetEditorFixture({
      activeShape: 'pipeline',
      selectedSeatId: 'reviewer',
      viewMode: 'live',
      yamlOpen: false
    }),
  render: () => (
    <FixtureFrame>
      <OrchestrationChartsPage
        fixtureRuns={FIXTURE_RUNS}
        fixtureLiveSnapshot={FIXTURE_LIVE_SNAPSHOT}
      />
    </FixtureFrame>
  )
})
