import { translate } from '@/i18n/i18n'
import {
  resolveAgentTypeFromTerminalTitle,
  resolveLeafIdForTitleFallback
} from '@/lib/workspace/activity/worktree-title-derived-agent-rows'
import {
  processReadAgent,
  type TitleDerivedPaneForeground
} from '@/lib/workspace/activity/title-derived-pane-agent-identity'
import { collectLeafIdsInReplayCreationOrder } from '@/lib/terminal/layout/terminal-layout-leaf-traversal'
import { detectAgentStatusFromTitle } from '../../../../../shared/agent-status/title/agent-title-status'
import { tabHasLivePty } from '../../../../../shared/workspace-layout/terminal-surfaces/tab-has-live-pty'
import {
  collectRuntimePaneLeafIds,
  isRuntimePaneTitleOrphan,
  liveSlotIdsAreDense,
  resolveRuntimePaneTitleLeafIdFromRoot
} from '../../../../../shared/workspace-layout/terminal-topology/runtime-pane-title-leaf-id'
import { FIRST_PANE_ID } from '../../../../../shared/workspace-layout/pane-key'
import {
  isTerminalLeafId,
  makePaneKey
} from '../../../../../shared/workspace-layout/stable-pane-id'
import { containsAgentSpinnerGlyph } from '../../../../../shared/agent-status/title/agent-title-glyphs'
import { isSyntheticAgentPermissionTitle } from '../../../../../shared/agent-status/title/synthetic-agent-title'
import { hasOwnBrowserActivity } from './worktree-activity-state'
import type { BrowserWorkspace } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import type {
  TerminalLayoutSnapshot,
  TerminalPaneLayoutNode,
  TerminalTab
} from '../../../../../shared/workspace-layout/terminal-tab-types'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import type { LiveAgentWorktreeStatus } from '../../../../../shared/sidebar-list/feed-facts/workspace-activity-facts'
import {
  rankWorktreeStatus,
  type WorktreeStatus
} from '../../../../../shared/worktree/row-display/worktree-status-rollup'

type WorktreeStatusHeuristicOptions = {
  liveAgentStatus?: LiveAgentWorktreeStatus
  /** An awake chat tab has no PTY until its first message, but the user sees an open session. */
  hasStructuredChat?: boolean
  agentStatusPaneIdsByTabId?: Record<string, ReadonlySet<string>>
  /** Stale rows suppress Orca's generated permission labels; native title fallback stays live. */
  stalePaneIdsByTabId?: Record<string, ReadonlySet<string>>
  terminalLayoutsByTabId?: Record<string, TerminalLayoutSnapshot | undefined>
  terminalLayoutRootsByTabId?: Record<string, TerminalPaneLayoutNode | null | undefined>
  /** Live process reads name a hand-started agent that has no launchAgent and no provider in its title. */
  paneForegroundAgentByPaneKey?: Record<string, TitleDerivedPaneForeground>
}

const STATUS_LABELS: Record<WorktreeStatus, string> = {
  get active() {
    return translate('workspace.activity.active', 'Active')
  },
  get working() {
    return translate('workspace.activity.working', 'Working')
  },
  get monitoring() {
    return translate('workspace.activity.monitoring', 'Monitoring background tasks')
  },
  get permission() {
    return translate('workspace.activity.permission', 'Needs permission')
  },
  get failed() {
    return translate('workspace.activity.failed', 'Failed')
  },
  get interrupted() {
    return translate('workspace.activity.interrupted', 'Interrupted')
  },
  get unconfirmed() {
    return translate('workspace.activity.unconfirmed', 'Couldn’t confirm')
  },
  get done() {
    return translate('workspace.activity.done', 'Done')
  },
  get inactive() {
    return translate('workspace.activity.inactive', 'Inactive')
  }
}

export function getWorktreeStatus(
  tabs: readonly Pick<TerminalTab, 'id' | 'title' | 'launchAgent'>[],
  browserTabs: readonly Pick<BrowserWorkspace, 'id' | 'isPairedDesktopPage'>[],
  ptyIdsByTabId: Record<string, string[]>,
  runtimePaneTitlesByTabId: Record<string, Record<number, string>> = {},
  options: WorktreeStatusHeuristicOptions = {}
): WorktreeStatus {
  // Why: tab.ptyId is a wake-hint that survives sleep, not a liveness signal; gate on ptyIdsByTabId, which sleep/kill clear when the PTY dies.
  const liveTabs = tabs.filter((tab) => tabHasLivePty(ptyIdsByTabId, tab.id))

  // Why: tab.title tracks only the most-recently-focused pane (onActivePaneChange in use-terminal-pane-lifecycle.ts); consult per-pane titles so the spinner reflects aggregate tab state.
  const hasStatus = (status: 'permission' | 'working'): boolean =>
    liveTabs.some(
      (tab) =>
        tabStatusCount(
          tab,
          runtimePaneTitlesByTabId,
          ptyIdsByTabId[tab.id],
          status,
          options,
          'first'
        ) > 0
    )

  if (options.liveAgentStatus === 'permission' || hasStatus('permission')) {
    return 'permission'
  }
  if (options.liveAgentStatus === 'working' || hasStatus('working')) {
    return 'working'
  }
  if (options.liveAgentStatus === 'monitoring') {
    return 'monitoring'
  }
  if (liveTabs.length > 0 || hasOwnBrowserActivity(browserTabs) || options.hasStructuredChat) {
    // Why: browser-only and chat-only worktrees (no PTY) are still active from the user's point of view.
    return 'active'
  }
  return 'inactive'
}

function tabStatusCount(
  tab: Pick<TerminalTab, 'id' | 'title' | 'launchAgent'>,
  runtimePaneTitlesByTabId: Record<string, Record<number, string>>,
  ptyIds: string[],
  status: 'permission' | 'working',
  options: WorktreeStatusHeuristicOptions,
  mode: 'first' | 'all'
): number {
  const freshPaneIds = options.agentStatusPaneIdsByTabId?.[tab.id]
  const permissionPaneIds = suppressingPaneIds(tab.id, status, options)
  const paneTitles = runtimePaneTitlesByTabId[tab.id]
  if (paneTitles && Object.keys(paneTitles).length > 0) {
    const layout = options.terminalLayoutsByTabId?.[tab.id]
    const tabLayoutRoot = options.terminalLayoutRootsByTabId?.[tab.id] ?? layout?.root
    const paneTitleEntries = Object.entries(paneTitles)
    const leafIds = collectRuntimePaneLeafIds(tabLayoutRoot)
    const layoutLeafIds = tabLayoutRoot ? new Set(leafIds) : null
    const liveSlotIds = paneTitleEntries
      .map(([id]) => Number(id))
      .filter((id) => id >= FIRST_PANE_ID)
    const liveSlotsAreDense = liveSlotIdsAreDense(liveSlotIds, leafIds.length)
    // A runtime slot and its durable leaf can both name the same pane during a layout update.
    const matches = mode === 'all' ? new Set<string>() : null
    let hasCurrentPaneTitle = false
    let attributableLeafIdBySlot: ReadonlyMap<string, string> | undefined
    for (const [runtimePaneId, title] of paneTitleEntries) {
      const agentStatusPaneIds =
        status === 'permission' && isSyntheticAgentPermissionTitle(title)
          ? permissionPaneIds
          : freshPaneIds
      const paneIdNumber = Number(runtimePaneId)
      const leafId =
        !liveSlotsAreDense && paneIdNumber >= FIRST_PANE_ID
          ? resolveLeafIdForTitleFallback({
              layout,
              leafIds,
              ptyIds,
              liveSlotIds,
              liveSlotsAreDense,
              paneId: paneIdNumber,
              title
            })
          : resolveRuntimePaneTitleLeafIdFromRoot(tabLayoutRoot, runtimePaneId)
      // A removed pane's last title is no longer evidence for this tab.
      if (layoutLeafIds && isRuntimePaneTitleOrphan(runtimePaneId, layoutLeafIds)) {
        continue
      }
      hasCurrentPaneTitle = true
      // Why: runtime titles can precede layout hydration (SSH/replay); with one title and one agent row, prefer that row over a stale spinner.
      const hasSingleUnmappedAgentStatusPane =
        leafId === null && agentStatusPaneIds?.size === 1 && paneTitleEntries.length === 1
      if (
        agentStatusPaneIds?.has(runtimePaneId) ||
        (leafId !== null && agentStatusPaneIds?.has(leafId)) ||
        hasSingleUnmappedAgentStatusPane
      ) {
        continue
      }
      if (detectAgentStatusFromTitle(title) !== status) {
        continue
      }
      let attributable = titleStatusIsAgentAttributable(title, tab.launchAgent)
      let paneId = leafId ?? runtimePaneId
      const foreground = options.paneForegroundAgentByPaneKey
      if (!attributable && !tab.launchAgent && foreground && containsAgentSpinnerGlyph(title)) {
        attributableLeafIdBySlot ??= collectProcessReadLeafIdsBySlot(
          paneTitles,
          tabLayoutRoot,
          layoutLeafIds
        )
        const paneLeafId = attributableLeafIdBySlot.get(runtimePaneId)
        if (paneLeafId && processReadAgent(foreground[makePaneKey(tab.id, paneLeafId)], title)) {
          attributable = true
          paneId = paneLeafId
        }
      }
      if (attributable) {
        if (!matches) {
          return 1
        }
        matches.add(paneId)
      }
    }
    if (hasCurrentPaneTitle) {
      return matches?.size ?? 0
    }
  }
  // Why: a tab title can't identify its pane; once an agent row owns one, prefer the row over a completed pane's stale "working" title.
  const agentStatusPaneIds =
    status === 'permission' && isSyntheticAgentPermissionTitle(tab.title)
      ? permissionPaneIds
      : freshPaneIds
  if (agentStatusPaneIds && agentStatusPaneIds.size > 0) {
    return 0
  }
  return Number(
    detectAgentStatusFromTitle(tab.title) === status &&
      titleStatusIsAgentAttributable(tab.title, tab.launchAgent)
  )
}

/**
 * Pane ids whose title must not drive `status` for this tab. Fresh rows suppress every heuristic;
 * stale rows suppress synthetic permission labels only. Returns the fresh set itself
 * when there is nothing to add, so the common path allocates nothing.
 */
function suppressingPaneIds(
  tabId: string,
  status: 'permission' | 'working',
  options: WorktreeStatusHeuristicOptions
): ReadonlySet<string> | undefined {
  const fresh = options.agentStatusPaneIdsByTabId?.[tabId]
  if (status !== 'permission') {
    return fresh
  }
  const stale = options.stalePaneIdsByTabId?.[tabId]
  if (!stale || stale.size === 0) {
    return fresh
  }
  if (!fresh || fresh.size === 0) {
    return stale
  }
  return new Set([...fresh, ...stale])
}

// Why: require agent attribution so a bare never-cleared spinner title can't spin the dot "0 agents" forever with no matching sidebar row.
function titleStatusIsAgentAttributable(title: string, launchAgent?: TuiAgent | null): boolean {
  if (resolveAgentTypeFromTerminalTitle(title) !== null) {
    return true
  }
  // Spinner proves activity, not provider (Claude titles lack it, #9040); use launch identity like sidebar rows (#9647).
  return Boolean(launchAgent) && containsAgentSpinnerGlyph(title)
}

/** Only slots the title-derived row builder maps the same way (lone leaf, or dense live ids in creation
 *  order) are attributable, so a process-attributed spin always has a matching row. Sparse and parked slots stay out. */
function collectProcessReadLeafIdsBySlot(
  paneTitles: Record<number, string>,
  layoutRoot: TerminalPaneLayoutNode | null | undefined,
  layoutLeafIds: ReadonlySet<string> | null
): ReadonlyMap<string, string> {
  const leafIdBySlot = new Map<string, string>()
  if (!layoutRoot || !layoutLeafIds) {
    return leafIdBySlot
  }
  // Integer keys enumerate ascending, matching the row builder's live-slot order.
  const liveSlotIds = Object.keys(paneTitles).filter((paneId) => Number(paneId) >= FIRST_PANE_ID)
  if (layoutRoot.type === 'leaf') {
    const [firstSlot] = liveSlotIds
    if (firstSlot !== undefined && isTerminalLeafId(layoutRoot.leafId)) {
      leafIdBySlot.set(firstSlot, layoutRoot.leafId)
    }
    return leafIdBySlot
  }
  if (!liveSlotIdsAreDense(liveSlotIds.map(Number), layoutLeafIds.size)) {
    return leafIdBySlot
  }
  const replayLeafIds = collectLeafIdsInReplayCreationOrder(layoutRoot)
  liveSlotIds.forEach((slot, index) => {
    const leafId = replayLeafIds[index]
    if (leafId && isTerminalLeafId(leafId)) {
      leafIdBySlot.set(slot, leafId)
    }
  })
  return leafIdBySlot
}

export function getWorktreeStatusLabel(status: WorktreeStatus): string {
  return STATUS_LABELS[status]
}

/**
 * Apply the WorktreeCard priority overlay on top of the title-heuristic base. Explicit agent rows may
 * promote the dot; sleeping pane rows stay excluded from the dot.
 *
 * Map args are narrowed to this worktree. `hasPermission`/`hasLiveWorking`/
 * `hasLiveDone` are fresh hook entries ({blocked,waiting} / {working} / {done});
 */
type ResolveWorktreeStatusArgs = {
  tabs: readonly Pick<TerminalTab, 'id' | 'title' | 'launchAgent'>[]
  browserTabs: readonly Pick<BrowserWorkspace, 'id' | 'isPairedDesktopPage'>[]
  hasStructuredChat?: boolean
  ptyIdsByTabId: Record<string, string[]>
  runtimePaneTitlesByTabId?: Record<string, Record<number, string>>
  agentStatusPaneIdsByTabId?: Record<string, ReadonlySet<string>>
  stalePaneIdsByTabId?: Record<string, ReadonlySet<string>>
  terminalLayoutsByTabId?: Record<string, TerminalLayoutSnapshot | undefined>
  terminalLayoutRootsByTabId?: Record<string, TerminalPaneLayoutNode | null | undefined>
  paneForegroundAgentByPaneKey?: Record<string, TitleDerivedPaneForeground>
  hasPermission: boolean
  hasLiveWorking: boolean
  hasLiveMonitoring?: boolean
  hasFailed?: boolean
  hasInterrupted?: boolean
  hasUnconfirmed?: boolean
  hasLiveDone: boolean
}

/** Count working panes in live tabs even when a permission prompt wins the status dot. */
export function countWorkingTerminalTitles(args: ResolveWorktreeStatusArgs): number {
  const titles = args.runtimePaneTitlesByTabId ?? {}
  let count = 0
  for (const tab of args.tabs) {
    if (tabHasLivePty(args.ptyIdsByTabId, tab.id)) {
      count += tabStatusCount(tab, titles, args.ptyIdsByTabId[tab.id], 'working', args, 'all')
    }
  }
  return count
}

export function resolveWorktreeStatusParts(args: ResolveWorktreeStatusArgs): {
  /** What the terminal titles alone say, before explicit agent rows rank over it. */
  heuristic: WorktreeStatus
  status: WorktreeStatus
} {
  const heuristic = getWorktreeStatus(
    args.tabs,
    args.browserTabs,
    args.ptyIdsByTabId,
    args.runtimePaneTitlesByTabId ?? {},
    {
      hasStructuredChat: args.hasStructuredChat,
      agentStatusPaneIdsByTabId: args.agentStatusPaneIdsByTabId,
      stalePaneIdsByTabId: args.stalePaneIdsByTabId,
      terminalLayoutsByTabId: args.terminalLayoutsByTabId,
      terminalLayoutRootsByTabId: args.terminalLayoutRootsByTabId,
      paneForegroundAgentByPaneKey: args.paneForegroundAgentByPaneKey
    }
  )
  return { heuristic, status: rankWorktreeStatus(heuristic, args) }
}

export function resolveWorktreeStatus(args: ResolveWorktreeStatusArgs): WorktreeStatus {
  return resolveWorktreeStatusParts(args).status
}
