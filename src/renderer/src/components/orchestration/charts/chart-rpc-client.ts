import type { WorkerApprovalDecision } from '../../../../../shared/orchestration/approvals/worker-approval-payload'
import type { ChartValidationResult } from '../../../../../shared/orchestration/charts/chart-graph-validation'
import type {
  ChartRunSnapshot,
  ChartRunSummary,
  ChartSetupSeatReceipt
} from '../../../../../shared/orchestration/charts/chart-live-types'
import type {
  ChartScope,
  ChartShape,
  OrchestrationChartBlueprint
} from '../../../../../shared/orchestration/charts/chart-schema'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { parseWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { getRuntimeTargetForWorktreeOwner } from '@/lib/files/access/file-owner-runtime-target'
import { findFirstIndexedWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner-index'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import type { AppState } from '@/store/types'

export type ChartSetupProgressState = {
  active: boolean
  minimized: boolean
  runId?: string
  chartName: string
  objective: string
  seats: ChartSetupSeatReceipt[]
  error?: string
  abortController?: AbortController
}

export type ActiveChartWorkspaceContext = {
  workspaceId: string
  label: string
  path: string
  isGitRepo: boolean
  projectId: string
  isRemote: boolean
  target: RuntimeClientTarget
}

function buildWorktreeContext(
  state: Pick<AppState, 'repos' | 'worktreesByRepo' | 'folderWorkspaces'>,
  wt: AppState['worktreesByRepo'][string][number]
): ActiveChartWorkspaceContext {
  const repo = state.repos.find((r) => r.id === wt.repoId)
  return {
    workspaceId: wt.id,
    label: wt.displayName || wt.path,
    path: wt.path,
    isGitRepo: true,
    projectId: repo?.id ?? wt.repoId,
    isRemote: Boolean(repo?.connectionId),
    target: getRuntimeTargetForWorktreeOwner(state, wt.id) ?? { kind: 'local' }
  }
}

function buildFolderContext(
  folder: AppState['folderWorkspaces'][number]
): ActiveChartWorkspaceContext {
  return {
    workspaceId: folder.id,
    label: folder.name,
    path: folder.folderPath,
    isGitRepo: false,
    projectId: folder.id,
    isRemote: false,
    target: { kind: 'local' }
  }
}

export function resolveActiveChartWorkspace(
  state: Pick<AppState, 'activeWorktreeId' | 'repos' | 'worktreesByRepo' | 'folderWorkspaces'>
): ActiveChartWorkspaceContext | null {
  const activeId = state.activeWorktreeId?.trim()
  if (activeId) {
    const parsed = parseWorkspaceKey(activeId)
    if (parsed?.type === 'folder') {
      const folder = selectFolderWorkspaces(state).find(
        (f) => f.id === activeId || f.id === parsed.folderWorkspaceId
      )
      return folder ? buildFolderContext(folder) : null
    }
    const wtId = parsed?.type === 'worktree' ? parsed.worktreeId : activeId
    const wt = findFirstIndexedWorktree(selectWorktreesByRepo(state), wtId)
    if (wt) {
      return buildWorktreeContext(state, wt)
    }
    const folder = selectFolderWorkspaces(state).find((f) => f.id === activeId)
    return folder ? buildFolderContext(folder) : null
  }
  const firstWt = Object.values(selectWorktreesByRepo(state)).flat()[0]
  if (firstWt) {
    return buildWorktreeContext(state, firstWt)
  }
  const firstFolder = selectFolderWorkspaces(state)[0]
  return firstFolder ? buildFolderContext(firstFolder) : null
}

export function rpcListCharts(
  target: RuntimeClientTarget,
  worktreeId?: string
): Promise<{
  charts: OrchestrationChartBlueprint[]
  warnings: { file: string; message: string }[]
}> {
  return callRuntimeRpc(target, 'orchestration.chartList', {
    ...(worktreeId ? { worktree: `id:${worktreeId}` } : {}),
    includeProfile: true
  })
}

export function rpcGetChart(
  target: RuntimeClientTarget,
  params: { id?: string; slug?: string; scope?: ChartScope; worktreeId?: string }
): Promise<{ chart: OrchestrationChartBlueprint; validation: ChartValidationResult }> {
  return callRuntimeRpc(target, 'orchestration.chartGet', {
    ...(params.id ? { id: params.id } : {}),
    ...(params.slug ? { slug: params.slug } : {}),
    ...(params.scope ? { scope: params.scope } : {}),
    ...(params.worktreeId ? { worktree: `id:${params.worktreeId}` } : {})
  })
}

export function rpcSaveChart(
  target: RuntimeClientTarget,
  blueprint: OrchestrationChartBlueprint,
  worktreeId?: string
): Promise<{
  saved: boolean
  blueprint: OrchestrationChartBlueprint
  validation: ChartValidationResult
}> {
  return callRuntimeRpc(target, 'orchestration.chartSave', {
    blueprint,
    ...(worktreeId ? { worktree: `id:${worktreeId}` } : {})
  })
}

export function rpcDeleteChart(
  target: RuntimeClientTarget,
  params: { id?: string; slug?: string; scope?: ChartScope; worktreeId?: string }
): Promise<{ deleted: boolean }> {
  return callRuntimeRpc(target, 'orchestration.chartDelete', {
    ...(params.id ? { id: params.id } : {}),
    ...(params.slug ? { slug: params.slug } : {}),
    ...(params.scope ? { scope: params.scope } : {}),
    ...(params.worktreeId ? { worktree: `id:${params.worktreeId}` } : {})
  })
}

export function rpcDraftChart(
  target: RuntimeClientTarget,
  params: {
    prompt: string
    shape: ChartShape
    agentId?: string
    model?: string
    worktreeId?: string
  },
  signal?: AbortSignal
): Promise<
  | { ok: true; blueprint: OrchestrationChartBlueprint; agentLabel?: string }
  | { ok: false; error: string; canceled?: boolean }
> {
  return callRuntimeRpc(
    target,
    'orchestration.chartDraft',
    {
      prompt: params.prompt,
      shape: params.shape,
      ...(params.agentId ? { agentId: params.agentId } : {}),
      ...(params.model ? { model: params.model } : {}),
      ...(params.worktreeId ? { worktree: `id:${params.worktreeId}` } : {})
    },
    { signal, abortableLocal: true, timeoutMs: 120_000 }
  )
}

export function rpcStartChart(
  target: RuntimeClientTarget,
  params: { blueprint: OrchestrationChartBlueprint; worktreeId: string; objective?: string },
  signal?: AbortSignal
): Promise<{
  runId: string
  blueprint: OrchestrationChartBlueprint
  seats: ChartSetupSeatReceipt[]
}> {
  return callRuntimeRpc(
    target,
    'orchestration.chartStart',
    {
      blueprint: params.blueprint,
      worktree: `id:${params.worktreeId}`,
      ...(params.objective ? { objective: params.objective } : {})
    },
    { signal, abortableLocal: true, timeoutMs: 120_000 }
  )
}

export function rpcListChartRuns(
  target: RuntimeClientTarget,
  limit = 25
): Promise<{ runs: ChartRunSummary[] }> {
  return callRuntimeRpc(target, 'orchestration.chartRunList', { limit })
}

export function rpcReadChartRun(
  target: RuntimeClientTarget,
  runId: string
): Promise<{ snapshot: ChartRunSnapshot }> {
  return callRuntimeRpc(target, 'orchestration.chartRunRead', { runId })
}

export type RebindChartSeatResult = {
  rebound: boolean
  mode?: 'terminal' | 'spawn'
  seatId?: string
  receipt?: ChartSetupSeatReceipt
}

export function rpcRebindChartSeat(
  target: RuntimeClientTarget,
  params: {
    runId: string
    seatId: string
    worktreeId?: string
    agentId?: string
    model?: string
    terminal?: string
  }
): Promise<RebindChartSeatResult> {
  return callRuntimeRpc(target, 'orchestration.chartSeatRebind', {
    runId: params.runId,
    seatId: params.seatId,
    ...(params.worktreeId ? { worktree: `id:${params.worktreeId}` } : {}),
    ...(params.agentId ? { agentId: params.agentId } : {}),
    ...(params.model ? { model: params.model } : {}),
    ...(params.terminal ? { terminal: params.terminal } : {})
  })
}

export function rpcPromoteChartSeat(
  target: RuntimeClientTarget,
  runId: string,
  seatId: string
): Promise<{ promoted: boolean; blueprint: OrchestrationChartBlueprint }> {
  return callRuntimeRpc(target, 'orchestration.chartSeatPromote', { runId, seatId })
}

export function rpcResolveDecisionGate(
  target: RuntimeClientTarget,
  id: string,
  resolution: string
): Promise<unknown> {
  return callRuntimeRpc(target, 'orchestration.gateResolve', { id, resolution })
}

export function rpcAnswerWorkerApproval(
  target: RuntimeClientTarget,
  dispatchId: string,
  approvalId: string,
  decision: WorkerApprovalDecision
): Promise<unknown> {
  return callRuntimeRpc(target, 'orchestration.approvalAnswer', {
    dispatch: dispatchId,
    prompt: approvalId,
    decision,
    ...(decision === 'deny' ? { reason: 'Denied from Live Team Map.' } : {})
  })
}
