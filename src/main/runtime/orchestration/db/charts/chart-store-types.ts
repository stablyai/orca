import type {
  ChartRefusalRecord,
  ChartRunSummary,
  ChartSeatLiveStatus
} from '../../../../../shared/orchestration/charts/chart-live-types'
import type {
  ChartShape,
  OrchestrationChartBlueprint
} from '../../../../../shared/orchestration/charts/chart-schema'

export type StoredProfileChart = {
  id: string
  slug: string
  name: string
  shape: ChartShape
  blueprint: OrchestrationChartBlueprint
  createdAt: string
  updatedAt: string
}

export type SaveProfileChartInput = Omit<OrchestrationChartBlueprint, 'id'> & {
  id?: string
}

export type RunBlueprintRecord = {
  runId: string
  chartId: string | null
  chartName: string
  shape: ChartShape
  blueprint: OrchestrationChartBlueprint
  launchWorktreeId: string | null
  createdAt: string
}

export type SaveRunBlueprintInput = {
  runId: string
  chartId?: string | null
  blueprint: OrchestrationChartBlueprint
  launchWorktreeId?: string | null
}

export type SeatBindingRecord = {
  runId: string
  seatId: string
  taskId: string | null
  dispatchId: string | null
  agentHandle: string | null
  orcaSessionId: string | null
  status: ChartSeatLiveStatus
  updatedAt: string
}

export type UpsertSeatBindingInput = {
  runId: string
  seatId: string
  taskId?: string | null
  dispatchId?: string | null
  agentHandle?: string | null
  orcaSessionId?: string | null
  status: ChartSeatLiveStatus
}

export type SeatIdentityLookup = {
  dispatchId?: string | null
  agentHandle?: string | null
  orcaSessionId?: string | null
}

export type RecordChartRefusalInput = {
  runId: string
  fromSeatId?: string | null
  toSeatId?: string | null
  fromHandle: string
  toHandle: string
  attemptedAction: string
  expectedRoute: string
  reason: string
}

export type PipelineStageDecision = 'advanced' | 'rejected' | 'escalated'

export type PipelineStageStateRecord = {
  runId: string
  edgeId: string
  triggerDispatchId: string
  decision: PipelineStageDecision
  rejectCount: number
  gateId: string | null
  createdAt: string
}

export type RecordPipelineStageTransitionInput = {
  runId: string
  edgeId: string
  triggerDispatchId: string
  decision: PipelineStageDecision
  rejectCount?: number
  gateId?: string | null
}

export type ChartStoreMethods = {
  listProfileCharts: () => StoredProfileChart[]
  getProfileChart: (idOrSlug: string) => StoredProfileChart | null
  saveProfileChart: (blueprint: SaveProfileChartInput) => StoredProfileChart
  deleteProfileChart: (idOrSlug: string) => boolean
  hasAnyRunBlueprints: () => boolean
  saveRunBlueprintSnapshot: (input: SaveRunBlueprintInput) => RunBlueprintRecord
  getRunBlueprint: (runId: string) => RunBlueprintRecord | null
  updateRunBlueprintSnapshot: (
    runId: string,
    blueprint: OrchestrationChartBlueprint
  ) => RunBlueprintRecord | null
  listChartBackedRuns: (limit?: number) => ChartRunSummary[]
  upsertSeatBinding: (input: UpsertSeatBindingInput) => SeatBindingRecord
  listSeatBindings: (runId: string) => SeatBindingRecord[]
  getSeatBinding: (runId: string, seatId: string) => SeatBindingRecord | null
  findSeatByIdentity: (runId: string, identity: SeatIdentityLookup) => SeatBindingRecord | null
  recordChartRefusal: (input: RecordChartRefusalInput) => ChartRefusalRecord
  listChartRefusals: (runId: string, limit?: number) => ChartRefusalRecord[]
  recordPipelineStageTransition: (input: RecordPipelineStageTransitionInput) => {
    inserted: boolean
    record: PipelineStageStateRecord
  }
  getPipelineEdgeRejectCount: (runId: string, edgeId: string) => number
  findPipelineGateEscalation: (runId: string, edgeId: string) => PipelineStageStateRecord | null
}

export function toChartSeatLiveStatus(raw: string): ChartSeatLiveStatus {
  switch (raw) {
    case 'waiting':
    case 'starting':
    case 'running':
    case 'needs_you':
    case 'idle':
    case 'done':
    case 'failed':
    case 'vacant':
      return raw
    default:
      return 'idle'
  }
}
