import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import React, { createContext, useContext, useMemo } from 'react'
import { useShallow } from '@/store/shallow'
import { useAppStore } from '@/store/index'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { recomputeOn } from '@/lib/recompute-on'
import { readLiveRuntimePaneTitlesRecord } from '@/store/keyed-subscriptions/live-tab-title-store'
import { useLiveTabTitlesVersion } from '@/store/keyed-subscriptions/use-keyed-store-hooks'
import { hasAwakeStructuredChat } from '@/store/slices/agent-status/structured-sessions/structured-chat-slept-at'
import { AgentStateDot } from '@/components/agent/status/AgentStateDot'
import { StateIndicatorTooltip } from '@/components/agent/status/StateIndicatorTooltip'
import StatusIndicator from '@/components/sidebar/workspace-card/surface/StatusIndicator'
import '@/components/sidebar/workspace-card/activity/worktree-card-empty-inputs'
import { FilledBellIcon } from '@/components/sidebar/workspace-card/identity/worktree-card-glyphs'
import {
  buildExplicitEntriesByTabId,
  type TabPaneInputSources
} from '../../../../shared/sidebar-list/sorting/smart-attention'
import {
  isAgentStatusFreshForPane,
  AGENT_STATUS_STALE_AFTER_MS
} from '../../../../shared/agent-status/contracts/agent-status-freshness'
import { tabHasLivePty } from '../../../../shared/workspace-layout/terminal-surfaces/tab-has-live-pty'
import { getLiveAgentStatusByWorktreeId } from '@/lib/workspace/activity/worktree-activity-state'
import type { LiveAgentWorktreeStatus } from '../../../../shared/sidebar-list/feed-facts/workspace-activity-facts'
import { getWorktreeStatus, getWorktreeStatusLabel } from '@/lib/workspace/activity/worktree-status'
import { selectPaneForegroundAgentsForWorktree } from '@/components/sidebar/workspace-card/activity/worktree-card-status-inputs'
import type { WorktreeStatus } from '../../../../shared/worktree/row-display/worktree-status-rollup'
import {
  resolveRecentWorkspaceTabStatus,
  type RecentWorkspaceTabRow
} from '@/lib/workspace/search/palette/recent-workspace-tab-rows'
import {
  resolveTerminalTabAttentionBadge,
  terminalTabHasUnreadActivity,
  type TerminalTabAttentionBadge
} from '@/components/tab-bar/terminal-tabs/terminal-tab-activity-status'
import { useTranslate } from '@/i18n/use-translate'

import type { AgentStatusEntry } from '../../../../shared/agent-status/contracts/agent-status-types'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import type { BrowserWorkspace } from '../../../../shared/browser/workspaces/browser-workspace-types'
import type { TerminalTab } from '../../../../shared/workspace-layout/terminal-tab-types'
import type { Worktree } from '../../../../shared/worktree/types'
import { useNow } from '@/lib/window-activity/use-now'

/** Confines the app's hottest status subscriptions here so only the dots re-render on their churn. */
type PaletteLiveStatus = {
  liveAgentStatusByWorktreeId: ReadonlyMap<string, LiveAgentWorktreeStatus>
  agentStatusPaneIdsByTabId: Record<string, ReadonlySet<string>>
  stalePaneIdsByTabId: Record<string, ReadonlySet<string>>
  paneSources: TabPaneInputSources
  tabsByWorktree: Record<string, TerminalTab[]>
  browserTabsByWorktree: Record<string, BrowserWorkspace[]>
  unreadTerminalTabs: Record<string, true>
  unreadAgentCompletionPanes: Record<string, true>
  /** Bumped with the maps so consumers re-resolve `now`-sensitive freshness on the same tick. */
  statusEpoch: number
  now: number
}

const PaletteLiveStatusContext = createContext<PaletteLiveStatus | null>(null)

export function PaletteLiveStatusProvider({
  active,
  children
}: {
  /** Open, or still animating closed — matches the palette's own status-input gate. */
  active: boolean
  children: React.ReactNode
}): React.JSX.Element {
  const now = useNow(30_000, active)
  const liveTitlesVersion = useLiveTabTitlesVersion(active)
  const {
    agentStatusByPaneKey,
    runtimePaneTitlesByTabId: baselineRuntimePaneTitlesByTabId,
    ptyIdsByTabId,
    terminalLayoutsByTabId,
    tabsByWorktree,
    browserTabsByWorktree,
    migrationUnsupportedByPtyId,
    unreadTerminalTabs,
    unreadAgentCompletionPanes
  } = useAppStoreFields(
    [
      'agentStatusByPaneKey',
      'runtimePaneTitlesByTabId',
      'ptyIdsByTabId',
      'terminalLayoutsByTabId',
      'tabsByWorktree',
      'browserTabsByWorktree',
      'migrationUnsupportedByPtyId',
      'unreadTerminalTabs',
      'unreadAgentCompletionPanes'
    ],
    useShallow((s) =>
      active
        ? {
            agentStatusByPaneKey: s.agentStatusByPaneKey,
            runtimePaneTitlesByTabId: s.runtimePaneTitlesByTabId,
            ptyIdsByTabId: s.ptyIdsByTabId,
            terminalLayoutsByTabId: s.terminalLayoutsByTabId,
            tabsByWorktree: s.tabsByWorktree,
            browserTabsByWorktree: s.browserTabsByWorktree,
            migrationUnsupportedByPtyId: s.migrationUnsupportedByPtyId,
            unreadTerminalTabs: s.unreadTerminalTabs,
            unreadAgentCompletionPanes: s.unreadAgentCompletionPanes
          }
        : EMPTY_LIVE_INPUTS
    )
  )
  const runtimePaneTitlesByTabId = useMemo(
    () =>
      recomputeOn([liveTitlesVersion], () =>
        active
          ? readLiveRuntimePaneTitlesRecord(baselineRuntimePaneTitlesByTabId)
          : baselineRuntimePaneTitlesByTabId
      ),
    [active, baselineRuntimePaneTitlesByTabId, liveTitlesVersion]
  )
  const statusEpoch = useAppStoreKey('agentStatusEpoch', (agentStatusEpoch) =>
    active ? agentStatusEpoch : 0
  )

  const value = useMemo<PaletteLiveStatus>(() => {
    // Share one freshness tick so worktree state and its done dot cannot expire at different times.
    const entriesByTabId = buildExplicitEntriesByTabId(
      agentStatusByPaneKey,
      migrationUnsupportedByPtyId
    )
    const livePaneIds = buildLiveAgentStatusPaneIdsByTabId(entriesByTabId, now, ptyIdsByTabId)
    return {
      liveAgentStatusByWorktreeId: getLiveAgentStatusByWorktreeId(
        agentStatusByPaneKey,
        tabsByWorktree,
        now,
        ptyIdsByTabId
      ),
      agentStatusPaneIdsByTabId: livePaneIds.paneIdsByTabId,
      stalePaneIdsByTabId: livePaneIds.stalePaneIdsByTabId,
      paneSources: {
        entriesByTabId,
        ptyIdsByTabId,
        runtimePaneTitlesByTabId,
        terminalLayoutsByTabId
      },
      tabsByWorktree,
      browserTabsByWorktree,
      unreadTerminalTabs,
      unreadAgentCompletionPanes,
      statusEpoch,
      now
    }
  }, [
    agentStatusByPaneKey,
    browserTabsByWorktree,
    migrationUnsupportedByPtyId,
    ptyIdsByTabId,
    runtimePaneTitlesByTabId,
    statusEpoch,
    tabsByWorktree,
    terminalLayoutsByTabId,
    unreadAgentCompletionPanes,
    unreadTerminalTabs,
    now
  ])

  return (
    <PaletteLiveStatusContext.Provider value={value}>{children}</PaletteLiveStatusContext.Provider>
  )
}

/** Fresh rows suppress all title heuristics; stale rows suppress generated permission labels. */
function buildLiveAgentStatusPaneIdsByTabId(
  entriesByTabId: ReadonlyMap<string, readonly AgentStatusEntry[]>,
  now: number,
  ptyIdsByTabId: Record<string, string[]>
): {
  paneIdsByTabId: Record<string, ReadonlySet<string>>
  stalePaneIdsByTabId: Record<string, ReadonlySet<string>>
} {
  const paneIdsByTabId: Record<string, ReadonlySet<string>> = {}
  const stalePaneIdsByTabId: Record<string, ReadonlySet<string>> = {}
  for (const [tabId, entries] of entriesByTabId) {
    const paneIds = new Set<string>()
    const stalePaneIds = new Set<string>()
    const hasLivePty = tabHasLivePty(ptyIdsByTabId, tabId)
    for (const entry of entries) {
      const paneId = parsePaneKey(entry.paneKey)?.leafId
      if (!paneId) {
        continue
      }
      if (
        entry.restoredUnconfirmed !== true &&
        !isAgentStatusFreshForPane(entry, now, hasLivePty, AGENT_STATUS_STALE_AFTER_MS)
      ) {
        stalePaneIds.add(paneId)
        continue
      }
      paneIds.add(paneId)
    }
    if (paneIds.size > 0) {
      paneIdsByTabId[tabId] = paneIds
    }
    if (stalePaneIds.size > 0) {
      stalePaneIdsByTabId[tabId] = stalePaneIds
    }
  }
  return { paneIdsByTabId, stalePaneIdsByTabId }
}

const EMPTY_LIVE_INPUTS = Object.freeze({
  agentStatusByPaneKey: acceptedAgentStatuses(Object.entries({})),
  runtimePaneTitlesByTabId: {},
  ptyIdsByTabId: {},
  terminalLayoutsByTabId: {},
  tabsByWorktree: {},
  browserTabsByWorktree: {},
  migrationUnsupportedByPtyId: {},
  unreadTerminalTabs: {},
  unreadAgentCompletionPanes: {}
})

function useLiveStatus(): PaletteLiveStatus | null {
  return useContext(PaletteLiveStatusContext)
}

/** Own the live status subscription here so agent transitions do not re-render the palette list. */
export function PaletteWorktreeStatusDot({
  worktree
}: {
  worktree: Pick<Worktree, 'id'>
}): React.JSX.Element | null {
  const live = useLiveStatus()
  const hasStructuredChat = useAppStoreFields(
    ['unifiedTabsByWorktree', 'structuredChatSleptAtByPaneKey'],
    (s) =>
      hasAwakeStructuredChat(s.unifiedTabsByWorktree[worktree.id], s.structuredChatSleptAtByPaneKey)
  )
  const paneForegroundAgentByPaneKey = useAppStore((s) =>
    selectPaneForegroundAgentsForWorktree(s, worktree.id)
  )
  if (!live) {
    return null
  }
  const status = getWorktreeStatus(
    live.tabsByWorktree[worktree.id] ?? [],
    live.browserTabsByWorktree[worktree.id] ?? [],
    live.paneSources.ptyIdsByTabId,
    live.paneSources.runtimePaneTitlesByTabId,
    {
      liveAgentStatus: live.liveAgentStatusByWorktreeId.get(worktree.id),
      hasStructuredChat,
      agentStatusPaneIdsByTabId: live.agentStatusPaneIdsByTabId,
      stalePaneIdsByTabId: live.stalePaneIdsByTabId,
      terminalLayoutsByTabId: live.paneSources.terminalLayoutsByTabId,
      paneForegroundAgentByPaneKey
    }
  )
  return (
    <>
      <StatusIndicator status={status} aria-hidden="true" />
      <span className="sr-only">{getWorktreeStatusLabel(status)}</span>
    </>
  )
}

/** Share the tab strip’s attention ladder for recent chat/terminal rows. */
export function PaletteRecentTabStatusDot({
  row,
  fallback
}: {
  row: RecentWorkspaceTabRow | null
  fallback: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const live = useLiveStatus()
  const terminalTabId = row?.terminalTab?.id
  const status: WorktreeStatus | null =
    live && row?.terminalTab
      ? resolveRecentWorkspaceTabStatus(row, live.paneSources, live.now)
      : null
  const hasUnread =
    live != null &&
    terminalTabId != null &&
    terminalTabHasUnreadActivity({
      terminalTabId,
      unreadTerminalTabs: live.unreadTerminalTabs,
      unreadAgentCompletionPanes: live.unreadAgentCompletionPanes
    })
  const badge = resolveTerminalTabAttentionBadge({ status, hasUnread })
  if (badge == null) {
    return <>{fallback}</>
  }
  const statusLabel =
    badge === 'unread'
      ? // Reuse the translated tab-bar label for the same unread signal.
        t('auto.components.tab.bar.TerminalTabLeadingIcon.7ab2964bea', 'Unread agent completion')
      : getWorktreeStatusLabel(badge)
  // Why: the outer hit target owns the tooltip because the overlaid pip ignores pointer events.
  return (
    <StateIndicatorTooltip label={statusLabel}>
      <span className="relative inline-flex size-3.5 shrink-0 items-center justify-center">
        {fallback}
        <span
          // The popover-colored knockout separates the glyph from its icon without inheriting row selection.
          className="pointer-events-none absolute -right-0.5 -bottom-0.5 flex items-center justify-center rounded-full bg-popover ring-2 ring-popover"
          aria-hidden="true"
        >
          <RecentTabAttentionBadgeGlyph badge={badge} />
        </span>
        <span className="sr-only">{statusLabel}</span>
      </span>
    </StateIndicatorTooltip>
  )
}

function RecentTabAttentionBadgeGlyph({
  badge
}: {
  badge: TerminalTabAttentionBadge
}): React.JSX.Element {
  if (badge === 'unread') {
    return <FilledBellIcon className="size-2.5 text-amber-500 drop-shadow-sm" />
  }
  return <AgentStateDot state={badge} size="sm" title={null} />
}
