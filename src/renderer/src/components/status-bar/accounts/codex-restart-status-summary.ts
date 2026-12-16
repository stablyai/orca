import { awaitsCodexRestartAnswer } from '@/components/terminal-pane/account-restart/codex-restart-notice-state'
import { isLocalCodexSelectionLaneKey } from '@/lib/agent-session/accounts/codex-pane-selection-lane'
import { isOwnWorkspaceKey } from '@/lib/workspace/ownership/own-workspace-entries'
import type { CodexRestartNotice } from '@/store/terminals/terminal-contracts'
import type { AppState } from '@/store/types'
import {
  isRemoteRuntimePtyId,
  parseRemoteRuntimePtyId
} from '../../../../../shared/remote-runtime/remote-runtime-pty-id'
import { parseAppSshPtyId } from '../../../../../shared/remote-runtime/ssh/ssh-pty-id'

type TabLookup = Record<string, { id: string }[]>

export type CodexRestartStatusSummaryInput = {
  tabsByWorktree: TabLookup
  ptyIdsByTabId: Record<string, string[]>
  codexRestartNoticeByPtyId: Record<string, CodexRestartNotice | undefined>
}

export type CodexRestartStatusSummary = {
  stalePtyIds: string[]
  staleSessionCount: number
  staleTabCount: number
  staleWorktreeCount: number
}

export const EMPTY_CODEX_RESTART_STATUS_SUMMARY: CodexRestartStatusSummary = {
  stalePtyIds: [],
  staleSessionCount: 0,
  staleTabCount: 0,
  staleWorktreeCount: 0
}

const EMPTY_BULK_GROUP_COUNTS: ReadonlyMap<string, number> = new Map()

type SharedCodexRestartIndex = {
  summary: CodexRestartStatusSummary
  bulkGroupCountByPtyId: ReadonlyMap<string, number>
}

const EMPTY_SHARED_CODEX_RESTART_INDEX: SharedCodexRestartIndex = {
  summary: EMPTY_CODEX_RESTART_STATUS_SUMMARY,
  bulkGroupCountByPtyId: EMPTY_BULK_GROUP_COUNTS
}

/** Intersects PTY execution runtime owner with recorded selection lane; missing/unsupported owners fail closed to null. */
export function resolveCodexBulkRuntimeLaneKey(
  ptyId: string,
  noticeLaneKey?: string
): string | null {
  const laneKey = noticeLaneKey?.trim()
  if (!laneKey) {
    return null
  }
  if (parseAppSshPtyId(ptyId) !== null) {
    return null
  }
  if (isRemoteRuntimePtyId(ptyId)) {
    const environmentId = parseRemoteRuntimePtyId(ptyId)?.environmentId?.trim()
    return environmentId ? `remote:${environmentId}|${laneKey}` : null
  }
  return isLocalCodexSelectionLaneKey(laneKey) ? `local|${laneKey}` : null
}

/** Stable grouping key for a notice's destination account (never merges distinct IDs sharing an email label). */
export function codexDestinationAccountKey(
  notice: Pick<CodexRestartNotice, 'nextAccountId' | 'nextAccountLabel'>
): string {
  return notice.nextAccountId !== undefined
    ? `id:${notice.nextAccountId === null ? '__default__' : notice.nextAccountId}`
    : `label:${notice.nextAccountLabel}`
}

function buildSharedCodexRestartIndex({
  tabsByWorktree,
  ptyIdsByTabId,
  codexRestartNoticeByPtyId
}: CodexRestartStatusSummaryInput): SharedCodexRestartIndex {
  // Exclude scheduled restarts and dismissed notices; dismissed records retain launch-account memory only.
  const stalePtyIds = Object.entries(codexRestartNoticeByPtyId)
    .filter(([, notice]) => awaitsCodexRestartAnswer(notice))
    .map(([ptyId]) => ptyId)
  if (stalePtyIds.length === 0) {
    return EMPTY_SHARED_CODEX_RESTART_INDEX
  }

  const stalePtyIdSet = new Set(stalePtyIds)
  const staleTabIds = new Set<string>()
  for (const [tabId, ptyIds] of Object.entries(ptyIdsByTabId)) {
    if (ptyIds.some((ptyId) => stalePtyIdSet.has(ptyId))) {
      staleTabIds.add(tabId)
    }
  }

  const staleWorktreeIds = new Set<string>()
  const groupKeyByPtyId = new Map<string, string>()
  const groupCounts = new Map<string, number>()

  for (const [worktreeId, tabs] of Object.entries(tabsByWorktree)) {
    let worktreeHasStaleTab = false
    const ownWorkspace = isOwnWorkspaceKey(worktreeId)
    for (const tab of tabs) {
      if (!staleTabIds.has(tab.id)) {
        continue
      }
      worktreeHasStaleTab = true
      if (!ownWorkspace) {
        continue
      }
      for (const ptyId of ptyIdsByTabId[tab.id] ?? []) {
        if (!stalePtyIdSet.has(ptyId) || groupKeyByPtyId.has(ptyId)) {
          continue
        }
        const notice = codexRestartNoticeByPtyId[ptyId]
        if (!notice) {
          continue
        }
        const runtimeLaneKey = resolveCodexBulkRuntimeLaneKey(ptyId, notice.laneKey)
        if (!runtimeLaneKey) {
          continue
        }
        const groupKey = `${runtimeLaneKey}\0${codexDestinationAccountKey(notice)}`
        groupKeyByPtyId.set(ptyId, groupKey)
        groupCounts.set(groupKey, (groupCounts.get(groupKey) ?? 0) + 1)
      }
    }
    if (worktreeHasStaleTab) {
      staleWorktreeIds.add(worktreeId)
    }
  }

  const bulkGroupCountByPtyId = new Map<string, number>()
  for (const [ptyId, groupKey] of groupKeyByPtyId) {
    bulkGroupCountByPtyId.set(ptyId, groupCounts.get(groupKey) ?? 1)
  }

  return {
    summary: {
      stalePtyIds,
      staleSessionCount: stalePtyIds.length,
      staleTabCount: staleTabIds.size,
      staleWorktreeCount: staleWorktreeIds.size
    },
    bulkGroupCountByPtyId
  }
}

export function summarizeCodexRestartStatus(
  input: CodexRestartStatusSummaryInput
): CodexRestartStatusSummary {
  return buildSharedCodexRestartIndex(input).summary
}

let cachedNotices: AppState['codexRestartNoticeByPtyId'] | undefined
let cachedTabs: AppState['tabsByWorktree'] | undefined
let cachedPtys: AppState['ptyIdsByTabId'] | undefined
let cachedIndex: SharedCodexRestartIndex | undefined

/** Single shared memoized snapshot over (codexRestartNoticeByPtyId, tabsByWorktree, ptyIdsByTabId). */
export function getSharedCodexRestartIndex(
  state: Pick<AppState, 'codexRestartNoticeByPtyId' | 'tabsByWorktree' | 'ptyIdsByTabId'>
): SharedCodexRestartIndex {
  const notices = state.codexRestartNoticeByPtyId
  if (cachedNotices === notices && cachedTabs === undefined && cachedIndex) {
    return cachedIndex
  }
  if (cachedNotices !== notices && Object.keys(notices).length === 0) {
    cachedNotices = notices
    cachedTabs = undefined
    cachedPtys = undefined
    cachedIndex = EMPTY_SHARED_CODEX_RESTART_INDEX
    return cachedIndex
  }
  if (
    cachedIndex &&
    cachedNotices === notices &&
    cachedTabs === state.tabsByWorktree &&
    cachedPtys === state.ptyIdsByTabId
  ) {
    return cachedIndex
  }
  cachedNotices = notices
  cachedIndex = buildSharedCodexRestartIndex({
    tabsByWorktree: state.tabsByWorktree,
    ptyIdsByTabId: state.ptyIdsByTabId,
    codexRestartNoticeByPtyId: notices
  })
  // Dismissed and scheduled notices no longer depend on tab or PTY membership.
  const needsMembership = cachedIndex.summary.staleSessionCount > 0
  cachedTabs = needsMembership ? state.tabsByWorktree : undefined
  cachedPtys = needsMembership ? state.ptyIdsByTabId : undefined
  return cachedIndex
}

export function selectCodexRestartStatusSummary(
  state: Pick<AppState, 'codexRestartNoticeByPtyId' | 'tabsByWorktree' | 'ptyIdsByTabId'>
): CodexRestartStatusSummary {
  return getSharedCodexRestartIndex(state).summary
}

/** Primitive count selector for mounted awaiting Codex restart chips (O(1) per chip against shared memo). */
export function selectCodexBulkRestartPeerCount(
  state: Pick<AppState, 'codexRestartNoticeByPtyId' | 'tabsByWorktree' | 'ptyIdsByTabId'>,
  ptyId: string
): number {
  return getSharedCodexRestartIndex(state).bulkGroupCountByPtyId.get(ptyId) ?? 1
}
