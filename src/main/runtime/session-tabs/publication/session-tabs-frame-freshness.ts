// Freshness token and layout-cache oracle verification for cross-subscriber session-tabs frame reuse.

import type {
  RuntimeMobileSessionTabsResult,
  RuntimeMobileSessionTabsSnapshot,
  RuntimeSyncedTab
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  diffJsonValues,
  MAX_LAYOUT_CACHE_ORACLE_WORKSPACES
} from '../../../../shared/workspace-layout/layout-cache-oracle-diff'
import {
  failMainLayoutCacheOracle,
  isMainLayoutCacheOracleEnabled
} from '../../terminal/surface/layout-cache-oracle-gate'
import { chatPaneKey } from '../../../../shared/agent-session/view/structured-agent-session-projection'
import {
  hasValidMobileTerminalTabIdentity,
  mobileTerminalTabPaneKey
} from '../../session-lifecycle/projection/mobile-terminal-tab-pane-key'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { endedByUser } from '../../../agent-hooks/server/panes/pane-agent-identity'
import { windowStatusReplicaPool } from '../../session-graph/window-status-replica-pool'
import type { OrcaRuntimeWithRuntimeId } from '../../construction/runtime-identity-state'
import type {
  RuntimeLeafRecord,
  RuntimePtyWorktreeRecord
} from '../../terminal/records/runtime-terminal-state-records'

export type SessionTabsFrameSliceContext = {
  readonly graphStatus: string
  readonly authoritativeWindowId: number | null
  readonly rendererGeneration: string | null
  readonly hostTerminalTheme: unknown
  readonly bots: unknown
  readonly teammateHomesSession: unknown
  readonly ownedWorkspaces: ReadonlySet<string> | null
  readonly livePtyWorktrees: ReadonlySet<string>
  readonly hasProviderSnapshotFallback: boolean
  readonly structuredStore: {
    getConversation?: (sessionId: string) =>
      | {
          conversationName?: string | null
          conversationNameSource?: string | null
          provider?: string
          forkedFrom?: { sessionId: string } | null
          location?: { workspaceId?: string; executionHostId?: string }
        }
      | null
      | undefined
    getRecord?: (sessionId: string) =>
      | {
          conversationName?: string | null
          conversationNameSource?: string | null
          provider?: string
          forkedFrom?: { sessionId: string } | null
        }
      | null
      | undefined
  } | null
}

export type SessionTabsFrameFreshnessDeps = {
  readonly hasOwedVersion: (worktreeId: string) => boolean
  readonly deliverySource: (worktreeId: string) => unknown
  readonly tabs: ReadonlyMap<string, RuntimeSyncedTab>
  readonly leaves: ReadonlyMap<string, RuntimeLeafRecord>
  readonly ptysById: ReadonlyMap<string, RuntimePtyWorktreeRecord>
  readonly getLeafKey: (tabId: string, leafId: string) => string
  readonly getPtyAvailability: (ptyId: string) => boolean | null
  readonly getRendererStatusState: (paneKey: string) => 'absent' | 'empty' | 'active'
  readonly getProviderSessionRows: (paneKey: string) => AgentStatusIpcPayload[] | undefined
  readonly getStatusRows: (
    paneKey: string,
    terminalHandle: string | null
  ) => AgentStatusIpcPayload[]
  readonly getTrackedTitle: (ptyId: string | null) => string | null
  readonly getTitleDisplayClear: (ptyId: string | null) => unknown
  readonly isPaneResumeRetired: (paneKey: string) => boolean
  readonly hasLiveBrowserTabs: (worktreeId: string) => boolean
  readonly getSavedWorkspaceTabs: (worktreeId: string) => unknown
  readonly getAcceptedRendererSnapshot: (worktreeId: string) => unknown
}

export type SessionTabsFreshnessHost = {
  readonly runtime: OrcaRuntimeWithRuntimeId
  readonly tabs: ReadonlyMap<string, RuntimeSyncedTab>
  readonly leaves: ReadonlyMap<string, RuntimeLeafRecord>
  readonly ptysById: ReadonlyMap<string, RuntimePtyWorktreeRecord>
  readonly readPtyAvailability: (ptyId: string) => boolean | null
  readonly mobileSessionTabsByWorktree: {
    hasOwedVersion: (worktreeId: string) => boolean
    deliverySource: (worktreeId: string) => unknown
  }
  readonly acceptedRendererMobileSnapshotByWorktree: ReadonlyMap<string, unknown>
  readonly getAgentProviderSessionRowsForPaneFn?:
    | ((paneKey: string) => AgentStatusIpcPayload[] | undefined)
    | null
  readonly publicPaneStatusFn?:
    | ((paneKey: string, terminalHandle: string | null) => AgentStatusIpcPayload[])
    | null
  readonly frameCacheInputs: {
    readonly savedWorkspaceTabsForWorktree: (worktreeId: string) => unknown
  }
  readonly getLeafKey: (tabId: string, leafId: string) => string
  readonly getUnpersistedTrackedTitleForPty: (ptyId: string | null) => string | null
  readonly getPtyTitleDisplayClear: (ptyId: string | null) => unknown
  readonly readPaneAgentIdentity: (paneKey: string) => Parameters<typeof endedByUser>[0]
}

export function createSessionTabsFreshnessDeps(
  host: SessionTabsFreshnessHost,
  hasLiveBrowserTabs: (worktreeId: string) => boolean
): SessionTabsFrameFreshnessDeps {
  return {
    hasOwedVersion: (worktreeId) => host.mobileSessionTabsByWorktree.hasOwedVersion(worktreeId),
    deliverySource: (worktreeId) => host.mobileSessionTabsByWorktree.deliverySource(worktreeId),
    tabs: host.tabs,
    leaves: host.leaves,
    ptysById: host.ptysById,
    getLeafKey: (tabId, leafId) => host.getLeafKey(tabId, leafId),
    getPtyAvailability: (ptyId) => host.readPtyAvailability(ptyId),
    getRendererStatusState: (paneKey) => windowStatusReplicaPool(host.runtime).paneState(paneKey),
    getProviderSessionRows: (paneKey) => host.getAgentProviderSessionRowsForPaneFn?.(paneKey),
    getStatusRows: (paneKey, terminalHandle) =>
      host.publicPaneStatusFn?.(paneKey, terminalHandle) ?? [],
    getTrackedTitle: (ptyId) => host.getUnpersistedTrackedTitleForPty(ptyId),
    getTitleDisplayClear: (ptyId) => host.getPtyTitleDisplayClear(ptyId),
    isPaneResumeRetired: (paneKey) => endedByUser(host.readPaneAgentIdentity(paneKey)),
    hasLiveBrowserTabs,
    getSavedWorkspaceTabs: (worktreeId) =>
      host.frameCacheInputs.savedWorkspaceTabsForWorktree(worktreeId),
    getAcceptedRendererSnapshot: (worktreeId) =>
      host.acceptedRendererMobileSnapshotByWorktree.get(worktreeId)
  }
}

/** Compare two freshness tokens produced by `computeSessionTabsFreshnessToken` (or opaque scalars). */
export function freshnessTokensEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) {
    return true
  }
  if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) {
    return false
  }
  for (let i = 0; i < left.length; i += 1) {
    if (!Object.is(left[i], right[i])) {
      return false
    }
  }
  return true
}

/**
 * Compute a sound per-workspace freshness token capturing every external input read by
 * `toMobileSessionTabsResult`. Returns `undefined` for active/live workspaces (owed versions,
 * live PTYs, live browser tabs, un-inlined favicons, or active hook/replica status) so they
 * always project fresh, while idle background workspaces reuse cached frames in O(tabs).
 */
export function computeSessionTabsFreshnessToken(
  snapshot: RuntimeMobileSessionTabsSnapshot,
  ctx: SessionTabsFrameSliceContext,
  deps: SessionTabsFrameFreshnessDeps
): readonly unknown[] | undefined {
  const worktreeId = snapshot.worktree
  if (
    deps.hasOwedVersion(worktreeId) ||
    ctx.livePtyWorktrees.has(worktreeId) ||
    ctx.hasProviderSnapshotFallback
  ) {
    return undefined
  }
  const delivery = deps.deliverySource(worktreeId)
  if (delivery === undefined) {
    return undefined
  }
  const token: unknown[] = [
    delivery,
    ctx.graphStatus,
    ctx.authoritativeWindowId,
    ctx.rendererGeneration,
    ctx.hostTerminalTheme,
    ctx.bots,
    ctx.teammateHomesSession,
    ctx.ownedWorkspaces ? ctx.ownedWorkspaces.has(worktreeId) : false,
    deps.getAcceptedRendererSnapshot(worktreeId)
  ]
  let checkedSavedTabs = false
  let checkedLiveBrowsers = false
  for (const tab of snapshot.tabs) {
    if (tab.type === 'browser') {
      if (tab.faviconUrl?.startsWith('https:')) {
        return undefined
      }
      if (!checkedLiveBrowsers) {
        checkedLiveBrowsers = true
        if (deps.hasLiveBrowserTabs(worktreeId)) {
          return undefined
        }
      }
      continue
    }
    if (tab.type === 'agent-session') {
      const paneKey = chatPaneKey(tab.sessionId)
      const hookRows = deps.getProviderSessionRows(paneKey)
      if ((hookRows && hookRows.length > 0) || deps.getStatusRows(paneKey, null).length > 0) {
        return undefined
      }
      if (!checkedSavedTabs) {
        checkedSavedTabs = true
        token.push(deps.getSavedWorkspaceTabs(worktreeId))
      }
      const record = ctx.structuredStore?.getConversation?.(tab.sessionId)
      const resolved = (record && ctx.structuredStore?.getRecord?.(tab.sessionId)) ?? record
      const forkSourceId = resolved?.forkedFrom?.sessionId
      const source = forkSourceId ? ctx.structuredStore?.getRecord?.(forkSourceId) : undefined
      token.push(
        record?.location?.workspaceId,
        record?.location?.executionHostId,
        resolved?.conversationName,
        resolved?.conversationNameSource,
        resolved?.provider,
        forkSourceId,
        source?.conversationName,
        source?.conversationNameSource,
        source?.provider
      )
      continue
    }
    if (tab.type !== 'terminal') {
      continue
    }
    if (!hasValidMobileTerminalTabIdentity(tab)) {
      return undefined
    }
    if (tab.ptyId && deps.ptysById.has(tab.ptyId)) {
      return undefined
    }
    const syncedTab = deps.tabs.get(tab.parentTabId)
    const leaf = deps.leaves.get(deps.getLeafKey(tab.parentTabId, tab.leafId))
    if (leaf?.ptyId) {
      const live = deps.getPtyAvailability(leaf.ptyId) ?? deps.ptysById.get(leaf.ptyId)?.connected
      if (live) {
        return undefined
      }
    }
    const paneKey = mobileTerminalTabPaneKey(tab)
    const rendererState = ctx.authoritativeWindowId
      ? deps.getRendererStatusState(paneKey)
      : 'absent'
    if (rendererState === 'active') {
      return undefined
    }
    const hookRows = deps.getProviderSessionRows(paneKey)
    if (hookRows && hookRows.length > 0) {
      return undefined
    }
    if (deps.getStatusRows(paneKey, null).length > 0) {
      return undefined
    }
    const leafPtyId = leaf?.ptyId ?? null
    token.push(
      rendererState,
      syncedTab?.title,
      leafPtyId,
      leaf?.connected,
      leaf?.paneTitle,
      leaf?.paneTitleUpdatedAt,
      leaf?.lastOscTitle,
      leaf?.lastOscTitleAt,
      leafPtyId ? deps.getTrackedTitle(leafPtyId) : null,
      leafPtyId ? deps.getTitleDisplayClear(leafPtyId) : undefined,
      tab.agentStatus?.providerSession ? deps.isPaneResumeRetired(paneKey) : false
    )
  }
  return token
}

/** Verify a cached session-tabs base frame against a full recompute under `ORCA_LAYOUT_CACHE_ORACLE=1`. */
export function verifySessionTabsFrameCacheOracle(args: {
  worktreeId: string
  totalWorktrees: number
  cachedFrame: RuntimeMobileSessionTabsResult
  recompute: () => RuntimeMobileSessionTabsResult
}): void {
  if (
    !(import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') ||
    !isMainLayoutCacheOracleEnabled() ||
    args.totalWorktrees > MAX_LAYOUT_CACHE_ORACLE_WORKSPACES
  ) {
    return
  }
  const expected = args.recompute()
  const diffs = diffJsonValues('sessionTabsFrame', args.cachedFrame, expected)
  if (diffs.length > 0) {
    failMainLayoutCacheOracle('session-tabs-frame-cache', `worktree=${args.worktreeId}`, diffs)
  }
}
