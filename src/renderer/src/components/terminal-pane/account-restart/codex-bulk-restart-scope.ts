import {
  codexDestinationAccountKey,
  resolveCodexBulkRuntimeLaneKey,
  selectCodexBulkRestartPeerCount
} from '@/components/status-bar/accounts/codex-restart-status-summary'
import {
  createAccountRestartStartupLookupCache,
  resolveAgentAccountRestartResumeStartup,
  type AccountRestartStartupLookupCache
} from '@/lib/agent-session/accounts/agent-account-restart-startup'
import {
  collectHostPtyEvidence,
  type HostPtyEvidence
} from '@/lib/agent-session/hibernation/agent-hibernation-host-evidence'
import { toRuntimePtyId } from '@/lib/agent-session/hibernation/agent-hibernation-pane-eligibility'
import {
  classifyPaneLocalIdleState,
  isHostAttentionBusyForIdlePane
} from '@/lib/provider-accounts/account-switch-prompt'
import { ownWorkspaceEntries } from '@/lib/workspace/ownership/own-workspace-entries'
import type { AppState } from '@/store/types'
import {
  isTerminalLeafId,
  makePaneKey
} from '../../../../../shared/workspace-layout/stable-pane-id'
import { awaitsCodexRestartAnswer } from './codex-restart-notice-state'
import { isUnmountedForeignCodexPane } from './codex-bulk-restart-execution'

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
  isUnmountedForeign: boolean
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
  sessionCount: number
  worktreeCount: number
  freshCount: number
  busyCount: number
  uncertainCount: number
  unmountedForeignCount: number
  requiresConfirmation: boolean
  needsHostAttentionForDirectExecute: boolean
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
  unmountedForeignCount: number
}

const EMPTY_HOST_ATTENTION: Pick<HostPtyEvidence, 'attentionByWorktreeId'> = {
  attentionByWorktreeId: {}
}

function findBoundLeafId(state: AppState, tabId: string, ptyId: string): string | null {
  const leafId =
    Object.entries(state.terminalLayoutsByTabId[tabId]?.ptyIdsByLeafId ?? {}).find(
      ([, boundPtyId]) => boundPtyId === ptyId
    )?.[0] ?? null
  return leafId !== null && isTerminalLeafId(leafId) ? leafId : null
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
  return { isFresh, isBusy, isUncertain, isUnmountedForeign }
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
      for (const ptyId of state.ptyIdsByTabId[tab.id] ?? []) {
        if (seenPtyIds.has(ptyId)) {
          continue
        }
        const notice = state.codexRestartNoticeByPtyId[ptyId]
        if (
          !notice ||
          !awaitsCodexRestartAnswer(notice) ||
          resolveCodexBulkRuntimeLaneKey(ptyId, notice.laneKey) !== runtimeLaneKey ||
          codexDestinationAccountKey(notice) !== destinationKey
        ) {
          continue
        }
        seenPtyIds.add(ptyId)
        candidates.push({
          ptyId,
          worktreeId,
          tabId: tab.id,
          leafId: findBoundLeafId(state, tab.id, ptyId),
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
  let unmountedForeignCount = 0

  for (const candidate of group.candidates) {
    worktreeIds.add(candidate.worktreeId)
    const risk = assessCodexBulkCandidateRisk(state, candidate, lookupCache, hostAttention)
    freshCount += risk.isFresh ? 1 : 0
    busyCount += risk.isBusy ? 1 : 0
    uncertainCount += risk.isUncertain ? 1 : 0
    unmountedForeignCount += risk.isUnmountedForeign ? 1 : 0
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
    sessionCount: assessments.length,
    worktreeCount,
    freshCount,
    busyCount,
    uncertainCount,
    unmountedForeignCount,
    requiresConfirmation,
    needsHostAttentionForDirectExecute: !requiresConfirmation && hostAttention === undefined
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
    uncertainCount: plan.uncertainCount,
    unmountedForeignCount: plan.unmountedForeignCount
  }
}
