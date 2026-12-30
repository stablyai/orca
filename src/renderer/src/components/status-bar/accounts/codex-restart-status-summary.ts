import { comparableCodexLane } from '#shared/agent-accounts/codex/codex-selection-lane'
import { awaitsCodexRestartAnswer } from '@/components/terminal-pane/account-restart/codex-restart-notice-state'
import { canRestartCodexPane } from '@/components/terminal-pane/account-restart/codex-restart-availability'
import { isLocalCodexSelectionLaneKey } from '@/lib/agent-session/accounts/codex-pane-selection-lane'
import {
  isOwnWorkspaceKey,
  ownWorkspaceValues
} from '@/lib/workspace/ownership/own-workspace-entries'
import type { CodexRestartNotice } from '@/store/terminals/terminal-contracts'
import type { AppState } from '@/store/types'
import {
  isRemoteRuntimePtyId,
  parseRemoteRuntimePtyId
} from '../../../../../shared/remote-runtime/remote-runtime-pty-id'
import { parseAppSshPtyId } from '../../../../../shared/remote-runtime/ssh/ssh-pty-id'

type TabLookup = Record<string, { id: string; ptyId?: string | null }[]>

export type CodexRestartStatusSummaryInput = {
  tabsByWorktree: TabLookup
  ptyIdsByTabId: Record<string, string[]>
  codexRestartNoticeByPtyId: Record<string, CodexRestartNotice | undefined>
  runtimeStatusByEnvironmentId: AppState['runtimeStatusByEnvironmentId']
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
  const laneKey = comparableCodexLane(noticeLaneKey?.trim() ?? '')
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
  codexRestartNoticeByPtyId,
  runtimeStatusByEnvironmentId
}: CodexRestartStatusSummaryInput): SharedCodexRestartIndex {
  // Exclude scheduled restarts and dismissed notices; dismissed records retain launch-account memory only.
  const stalePtyIdSet = new Set(
    Object.entries(codexRestartNoticeByPtyId)
      .filter(([, notice]) => awaitsCodexRestartAnswer(notice))
      .map(([ptyId]) => ptyId)
  )
  if (stalePtyIdSet.size === 0) {
    return EMPTY_SHARED_CODEX_RESTART_INDEX
  }

  // A sleeping terminal is in no tab's live list; its tab still names it.
  const tabIdByPtyId = new Map<string, string>()
  for (const tab of ownWorkspaceValues(tabsByWorktree).flat()) {
    if (tab.ptyId && stalePtyIdSet.has(tab.ptyId) && !tabIdByPtyId.has(tab.ptyId)) {
      tabIdByPtyId.set(tab.ptyId, tab.id)
    }
    for (const ptyId of ptyIdsByTabId[tab.id] ?? []) {
      if (stalePtyIdSet.has(ptyId)) {
        tabIdByPtyId.set(ptyId, tab.id)
      }
    }
  }
  const bulkGroupCountByPtyId = new Map<string, number>()
  for (const ptyId of stalePtyIdSet) {
    if (!canRestartCodexPane(ptyId, tabIdByPtyId.get(ptyId), runtimeStatusByEnvironmentId)) {
      stalePtyIdSet.delete(ptyId)
      bulkGroupCountByPtyId.set(ptyId, 0)
    }
  }
  const staleTabIds = new Set<string>()
  for (const [tabId, ptyIds] of Object.entries(ptyIdsByTabId)) {
    if (ptyIds.some((ptyId) => stalePtyIdSet.has(ptyId))) {
      staleTabIds.add(tabId)
    }
  }
  const stalePtyIds = [...stalePtyIdSet]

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

let cachedNotices: AppState['codexRestartNoticeByPtyId'] | undefined
let cachedTabs: AppState['tabsByWorktree'] | undefined
let cachedPtys: AppState['ptyIdsByTabId'] | undefined
let cachedStatuses: AppState['runtimeStatusByEnvironmentId'] | undefined
let cachedIndex: SharedCodexRestartIndex | undefined

type CodexRestartIndexState = Pick<
  AppState,
  'codexRestartNoticeByPtyId' | 'tabsByWorktree' | 'ptyIdsByTabId' | 'runtimeStatusByEnvironmentId'
>

/** Single shared memoized snapshot over the notices, tabs, PTYs and host statuses. */
export function getSharedCodexRestartIndex(state: CodexRestartIndexState): SharedCodexRestartIndex {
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
    cachedPtys === state.ptyIdsByTabId &&
    cachedStatuses === state.runtimeStatusByEnvironmentId
  ) {
    return cachedIndex
  }
  cachedNotices = notices
  cachedIndex = buildSharedCodexRestartIndex({
    tabsByWorktree: state.tabsByWorktree,
    ptyIdsByTabId: state.ptyIdsByTabId,
    codexRestartNoticeByPtyId: notices,
    runtimeStatusByEnvironmentId: state.runtimeStatusByEnvironmentId
  })
  cachedStatuses = state.runtimeStatusByEnvironmentId
  // Dismissed and scheduled notices no longer depend on tab or PTY membership.
  const needsMembership = cachedIndex !== EMPTY_SHARED_CODEX_RESTART_INDEX
  cachedTabs = needsMembership ? state.tabsByWorktree : undefined
  cachedPtys = needsMembership ? state.ptyIdsByTabId : undefined
  return cachedIndex
}

export function selectCodexRestartStatusSummary(
  state: CodexRestartIndexState
): CodexRestartStatusSummary {
  return getSharedCodexRestartIndex(state).summary
}

/** Primitive count selector for mounted awaiting Codex restart chips (O(1) per chip against shared memo); 0 when Restart cannot work here. */
export function selectCodexBulkRestartPeerCount(
  state: CodexRestartIndexState,
  ptyId: string
): number {
  return getSharedCodexRestartIndex(state).bulkGroupCountByPtyId.get(ptyId) ?? 1
}
