import {
  codexDestinationAccountKey,
  resolveCodexBulkRuntimeLaneKey,
  selectCodexBulkRestartPeerCount
} from '@/components/status-bar/accounts/codex-restart-status-summary'
import { resolveAgentAccountRestartResumeStartup } from '@/lib/agent-session/accounts/agent-account-restart-startup'
import {
  createAccountRestartStartupLookupCache,
  type AccountRestartStartupLookupCache
} from '@/lib/agent-session/accounts/account-restart-lookup-cache'
import { isForeignMachineCodexPtyId } from '@/lib/agent-session/accounts/codex-pane-selection-lane'
import {
  collectHostPtyEvidence,
  type HostPtyEvidence
} from '@/lib/agent-session/hibernation/agent-hibernation-host-evidence'
import { toRuntimePtyId } from '@/lib/agent-session/hibernation/agent-hibernation-pane-eligibility'
import {
  classifyPaneLocalIdleState,
  isHostAttentionBusyForIdlePane
} from '@/lib/provider-accounts/account-switch-smart-sessions'
import { ownWorkspaceEntries } from '@/lib/workspace/ownership/own-workspace-entries'
import { hasRegisteredRuntimeTerminalTab } from '@/runtime/hosted-terminals/mounted-surfaces/mounted-terminal-tab-registry'
import type { AppState } from '@/store/types'
import {
  isTerminalLeafId,
  makePaneKey
} from '../../../../../shared/workspace-layout/stable-pane-id'
import { ptyDataHandlers } from '../pty-transport/shutdown/pty-shutdown-data-suspension'
import { awaitsCodexRestartAnswer } from './codex-restart-notice-state'

export {
  codexDestinationAccountKey,
  resolveCodexBulkRuntimeLaneKey,
  selectCodexBulkRestartPeerCount
}

export type CodexBulkRestartCandidate = {
  ptyId: string
  worktreeId: string
  tabId: string
  leafId: string | null
  startupCwd: string | null
  shellOverride?: string
}

export type CodexBulkRestartGroup = {
  runtimeLaneKey: string
  destinationAccount: { id?: string | null; label: string }
  destinationKey: string
  candidates: CodexBulkRestartCandidate[]
}

export type CodexBulkCandidateRisk = {
  isFresh: boolean
  isBusy: boolean
  isUncertain: boolean
}

export type CodexBulkCandidateAssessment = CodexBulkCandidateRisk & {
  candidate: CodexBulkRestartCandidate
  wasBusyOrUncertain: boolean
  wasFresh: boolean
}

export type CodexBulkRestartPlan = {
  runtimeLaneKey: string
  destinationAccount: { id?: string | null; label: string }
  destinationKey: string
  assessments: CodexBulkCandidateAssessment[]
  worktreeCount: number
  freshCount: number
  busyCount: number
  uncertainCount: number
  requiresConfirmation: boolean
}

export type FrozenCodexBulkCandidate = {
  ptyId: string
  worktreeId: string
  tabId: string
  leafId: string | null
  wasBusyOrUncertain: boolean
  wasFresh: boolean
}

export type FrozenCodexBulkRestartSnapshot = {
  originPtyId: string
  runtimeLaneKey: string
  destinationAccount: { id?: string | null; label: string }
  destinationKey: string
  candidates: readonly FrozenCodexBulkCandidate[]
  worktreeCount: number
  freshCount: number
  busyCount: number
  uncertainCount: number
}

const EMPTY_HOST_ATTENTION: Pick<HostPtyEvidence, 'attentionByWorktreeId'> = {
  attentionByWorktreeId: {}
}

export function isUnmountedForeignCodexPane(
  ptyId: string,
  tabId: string,
  worktreeId: string
): boolean {
  return (
    isForeignMachineCodexPtyId(ptyId) &&
    !ptyDataHandlers.has(ptyId) &&
    !hasRegisteredRuntimeTerminalTab(tabId, worktreeId)
  )
}

function buildLeafIdByPtyId(
  ptyIdsByLeafId: Record<string, string> | undefined
): ReadonlyMap<string, string> | null {
  if (!ptyIdsByLeafId) {
    return null
  }
  const byPtyId = new Map<string, string>()
  for (const [leafId, boundPtyId] of Object.entries(ptyIdsByLeafId)) {
    if (isTerminalLeafId(leafId) && !byPtyId.has(boundPtyId)) {
      byPtyId.set(boundPtyId, leafId)
    }
  }
  return byPtyId
}

/** Shared single-pane risk assessment used by both initial gating and confirm-time revalidation. */
export function assessCodexBulkCandidateRisk(
  state: AppState,
  candidate: CodexBulkRestartCandidate,
  lookupCache: AccountRestartStartupLookupCache,
  hostAttention?: Pick<HostPtyEvidence, 'attentionByWorktreeId'>
): CodexBulkCandidateRisk {
  const isFresh =
    candidate.leafId === null ||
    resolveAgentAccountRestartResumeStartup('codex', {
      worktreeId: candidate.worktreeId,
      tabId: candidate.tabId,
      leafId: candidate.leafId,
      shellOverride: candidate.shellOverride,
      startupCwd: candidate.startupCwd,
      lookupCache
    }) === null
  const isUnmountedForeign = isUnmountedForeignCodexPane(
    candidate.ptyId,
    candidate.tabId,
    candidate.worktreeId
  )
  const paneKey = candidate.leafId !== null ? makePaneKey(candidate.tabId, candidate.leafId) : null
  const localState =
    paneKey !== null ? classifyPaneLocalIdleState(state, 'codex', paneKey) : 'uncertain'
  let isBusy = localState === 'busy'
  let isUncertain = localState === 'uncertain' || isUnmountedForeign
  if (hostAttention !== undefined && !isBusy && !isUncertain && paneKey !== null) {
    const attention =
      hostAttention.attentionByWorktreeId[candidate.worktreeId]?.[toRuntimePtyId(candidate.ptyId)]
    if (attention === undefined) {
      isUncertain = true
    } else if (isHostAttentionBusyForIdlePane(state, paneKey, attention)) {
      isBusy = true
    }
  }
  return { isFresh, isBusy, isUncertain }
}

/** Collects owned-workspace panes matching originPtyId's provider, destination account, and runtime+selection lane. */
export function collectCodexBulkRestartGroup(
  state: AppState,
  originPtyId: string
): CodexBulkRestartGroup | null {
  const originNotice = state.codexRestartNoticeByPtyId[originPtyId]
  if (!originNotice || !awaitsCodexRestartAnswer(originNotice)) {
    return null
  }
  const runtimeLaneKey = resolveCodexBulkRuntimeLaneKey(originPtyId, originNotice.laneKey)
  if (!runtimeLaneKey) {
    return null
  }
  const destinationKey = codexDestinationAccountKey(originNotice)
  const candidates: CodexBulkRestartCandidate[] = []
  const seenPtyIds = new Set<string>()
  for (const [worktreeId, tabs] of ownWorkspaceEntries(state.tabsByWorktree)) {
    for (const tab of tabs) {
      let leafIdByPtyId: ReadonlyMap<string, string> | null | undefined
      for (const ptyId of state.ptyIdsByTabId[tab.id] ?? []) {
        if (seenPtyIds.has(ptyId)) {
          continue
        }
        const notice = state.codexRestartNoticeByPtyId[ptyId]
        if (
          !notice ||
          !awaitsCodexRestartAnswer(notice) ||
          resolveCodexBulkRuntimeLaneKey(ptyId, notice.laneKey) !== runtimeLaneKey ||
          codexDestinationAccountKey(notice) !== destinationKey ||
          selectCodexBulkRestartPeerCount(state, ptyId) === 0
        ) {
          continue
        }
        seenPtyIds.add(ptyId)
        if (leafIdByPtyId === undefined) {
          const layout = state.terminalLayoutsByTabId[tab.id]
          leafIdByPtyId = buildLeafIdByPtyId(layout?.ptyIdsByLeafId)
        }
        candidates.push({
          ptyId,
          worktreeId,
          tabId: tab.id,
          leafId: leafIdByPtyId?.get(ptyId) ?? null,
          startupCwd: tab.startupCwd ?? null,
          shellOverride: tab.shellOverride
        })
      }
    }
  }
  return {
    runtimeLaneKey,
    destinationAccount: {
      ...(originNotice.nextAccountId === undefined ? {} : { id: originNotice.nextAccountId }),
      label: originNotice.nextAccountLabel
    },
    destinationKey,
    candidates
  }
}

/** Evaluates workspace span, fresh/non-resumable relaunches, and busy/uncertain risk in O(N + R + P). */
export function evaluateCodexBulkRestartPlan(
  state: AppState,
  group: CodexBulkRestartGroup,
  hostAttention?: Pick<HostPtyEvidence, 'attentionByWorktreeId'>
): CodexBulkRestartPlan {
  const lookupCache = createAccountRestartStartupLookupCache(state)
  const worktreeIds = new Set<string>()
  const assessments: CodexBulkCandidateAssessment[] = []
  let freshCount = 0
  let busyCount = 0
  let uncertainCount = 0

  for (const candidate of group.candidates) {
    worktreeIds.add(candidate.worktreeId)
    const risk = assessCodexBulkCandidateRisk(state, candidate, lookupCache, hostAttention)
    freshCount += risk.isFresh ? 1 : 0
    busyCount += risk.isBusy ? 1 : 0
    uncertainCount += risk.isUncertain ? 1 : 0
    assessments.push({
      candidate,
      ...risk,
      wasBusyOrUncertain: risk.isBusy || risk.isUncertain,
      wasFresh: risk.isFresh
    })
  }

  const worktreeCount = worktreeIds.size
  const requiresConfirmation =
    worktreeCount > 1 || freshCount > 0 || busyCount > 0 || uncertainCount > 0
  return {
    runtimeLaneKey: group.runtimeLaneKey,
    destinationAccount: group.destinationAccount,
    destinationKey: group.destinationKey,
    assessments,
    worktreeCount,
    freshCount,
    busyCount,
    uncertainCount,
    requiresConfirmation
  }
}

export async function collectCodexBulkHostAttention(
  state: AppState,
  worktreeId: string
): Promise<Pick<HostPtyEvidence, 'attentionByWorktreeId'>> {
  try {
    return await collectHostPtyEvidence(state, worktreeId)
  } catch {
    return EMPTY_HOST_ATTENTION
  }
}

export function freezeCodexBulkRestartSnapshot(
  originPtyId: string,
  plan: CodexBulkRestartPlan
): FrozenCodexBulkRestartSnapshot {
  return {
    originPtyId,
    runtimeLaneKey: plan.runtimeLaneKey,
    destinationAccount: plan.destinationAccount,
    destinationKey: plan.destinationKey,
    candidates: plan.assessments.map((a) => ({
      ptyId: a.candidate.ptyId,
      worktreeId: a.candidate.worktreeId,
      tabId: a.candidate.tabId,
      leafId: a.candidate.leafId,
      wasBusyOrUncertain: a.wasBusyOrUncertain,
      wasFresh: a.wasFresh
    })),
    worktreeCount: plan.worktreeCount,
    freshCount: plan.freshCount,
    busyCount: plan.busyCount,
    uncertainCount: plan.uncertainCount
  }
}
