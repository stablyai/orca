import { agentCopyIdFromOptions } from '#shared/agent-launch/catalog/agent-copies'
import { ownWorkspaceValues } from '@/lib/workspace/ownership/own-workspace-entries'
import { resolveTerminalCreatedShell } from './terminal-created-shell'
import {
  isValidHostTerminalTabId,
  isValidMirroredHostTerminalTabId
} from '../../../../../../shared/workspace-layout/terminal-surfaces/terminal-tab-id'
import { getNextTerminalOrdinal } from '../../../../../../shared/workspace-layout/terminal-topology/terminal-tab-ordinal'
import { otherThreadOrdinals } from './other-thread-ordinals'
import { isTerminalLeafId } from '../../../../../../shared/workspace-layout/stable-pane-id'
import { getOrphanTerminalIds } from '../../retirement/terminal-orphan-cleanup'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../../shared/identifiers/non-secure-context-uuid'
import { newGroupSplitIn } from '@/runtime/workspace-layout/commands/layout-owner-new-group-split'
import { emptySplitGroup, splitGroupEntries } from '../../../slices/tabs/tabs-group-actions'
import type { TabSplitTarget } from '../../../slices/tabs/tabs-slice-contract'
import {
  mainFirstTerminalCreationFields,
  withMainTerminalFacts
} from './terminal-tab-create-through-layout-owner'
import { focusedTabSelectionKey } from '../../../slices/tabs/moved-tab-selection'
import {
  applyTabOrderSortValues,
  dedupeTabOrder,
  insertTabIdIntoOrder
} from '../../../../../../shared/workspace-layout/tab-groups/tab-order'
import { pushRecentTabId, sanitizeRecentTabIds } from '../../../slices/tabs/tab-selection-history'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { CommandOf } from '../../../../../../shared/workspace-layout/workspace-layout-command-types'
import type { Tab, TabGroup } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { TerminalTab } from '../../../../../../shared/workspace-layout/terminal-tab-types'
import type { TerminalSlice } from '../../terminal-state'
import type { AppState } from '../../../types'

export type CreateTabOptions = Parameters<TerminalSlice['createTab']>[3]

export type ReservedTerminalTabIds = { id: string; initialLeafId: string }

function terminalTabLaunchCopy(options: CreateTabOptions): string | undefined {
  const startup = options?.pendingStartup
  return (
    options?.launchAgentCopy ??
    startup?.launchConfig?.agentCopy ??
    agentCopyIdFromOptions(startup?.agentLaunch?.launch.sessionOptions)
  )
}

/** Build the terminal tab record and initial leaf id without mutating the store. */
export function buildTerminalTabDraft(
  s: AppState,
  worktreeId: string,
  shellOverride: string | undefined,
  options: CreateTabOptions,
  reserved?: ReservedTerminalTabIds
) {
  const orphanTerminalIds = getOrphanTerminalIds(s, worktreeId)
  const existing = (s.tabsByWorktree[worktreeId] ?? []).filter(
    (entry) => !orphanTerminalIds.has(entry.id)
  )
  // Trim ID hints: IPC can include empty IDs, which break pane-key routing.
  const trimmedHint = typeof options?.id === 'string' ? options.id.trim() : ''
  // Why: `web-terminal-` ids are reserved for mirrored host tabs, so an IPC-spread hint must not take one.
  const hintIsValid = options?.mirroredHostTab
    ? isValidMirroredHostTerminalTabId(trimmedHint)
    : isValidHostTerminalTabId(trimmedHint)
  const hintedId = trimmedHint.length > 0 && hintIsValid ? trimmedHint : undefined
  // Why: the caller's PTY routes agent status by this id, so a fresh id would orphan it and aliasing would corrupt another tab's.
  if (
    hintedId !== undefined &&
    ownWorkspaceValues(s.tabsByWorktree).some((tabs) => tabs.some((entry) => entry.id === hintedId))
  ) {
    throw new Error(`Terminal tab ${hintedId} already exists`)
  }
  const id = reserved?.id ?? hintedId ?? createBrowserUuid()
  const requestedInitialLeafId =
    options?.initialLeafId && isTerminalLeafId(options.initialLeafId)
      ? options.initialLeafId
      : undefined
  // Why: name the first pane at creation so the saved layout is never empty; the pane mounts and spawns into this leaf.
  const initialLeafId = reserved?.initialLeafId ?? requestedInitialLeafId ?? createBrowserUuid()
  const usedOrdinals = otherThreadOrdinals(s, worktreeId)
  const defaultTitle = `Terminal ${getNextTerminalOrdinal(existing, usedOrdinals)}`
  const quickCommandLabel = options?.quickCommandLabel?.trim()
  const startupCwd = options?.startupCwd
  const facts = options?.executionFacts
  const { folder, createdShellOverride } = resolveTerminalCreatedShell(
    s,
    worktreeId,
    shellOverride,
    options,
    facts
  )
  const launchAgentCopy = terminalTabLaunchCopy(options)
  let tab: TerminalTab = {
    id,
    // Why: CLI-created background sessions already own a PTY, so reveal attaches instead of spawning a duplicate.
    ptyId: options?.initialPtyId ?? null,
    worktreeId,
    // Why: reuse the lowest free ordinal so a fresh terminal stays "Terminal 1" after older tabs close, not a monotonic counter.
    title: defaultTitle,
    defaultTitle,
    ...(quickCommandLabel ? { quickCommandLabel } : {}),
    customTitle: null,
    color: null,
    sortOrder: existing.length,
    createdAt: Date.now(),
    ...(createdShellOverride !== undefined ? { shellOverride: createdShellOverride } : {}),
    ...(startupCwd && startupCwd.length > 0 ? { startupCwd } : {}),
    ...(options?.forceHostRuntime ? { forceHostRuntime: true } : {}),
    ...(launchAgentCopy ? { launchAgentCopy } : {}),
    ...(options?.launchAgent ? { launchAgent: options.launchAgent } : {}),
    ...(options?.agentLaunchPane ? { agentLaunchPane: options.agentLaunchPane } : {}),
    // Tag click-driven spawn so bind cannot reorder Recent/Smart via activity/sortEpoch.
    ...(options?.pendingActivationSpawn ? { pendingActivationSpawn: true } : {})
  }
  // A tab main already made is drawn with main's creation facts.

  tab = withMainTerminalFacts(tab)

  return { tab, initialLeafId, orphanTerminalIds, existing, folder, facts, usedOrdinals }
}

/** Build the unified tab-bar entry matching a newly created terminal tab draft. */
export function buildUnifiedTerminalTab(
  tab: TerminalTab,
  groupId: string,
  sortOrder: number,
  executionHostId: ExecutionHostId | undefined,
  viewMode: NonNullable<CreateTabOptions>['viewMode']
) {
  return {
    id: tab.id,
    entityId: tab.id,
    groupId,
    worktreeId: tab.worktreeId,
    contentType: 'terminal' as const,
    ...(executionHostId ? { executionHostId } : {}),
    label: tab.title,
    ...(tab.quickCommandLabel?.trim() ? { quickCommandLabel: tab.quickCommandLabel.trim() } : {}),
    customLabel: tab.customTitle,
    color: tab.color,
    sortOrder,
    createdAt: tab.createdAt,
    // Why: omit for non-agent tabs so they keep the implicit 'terminal' view mode.
    ...(viewMode ? { viewMode } : {})
  }
}

/** Place a new tab next to its in-group anchor on first draw, matching main's `placeNewTab`. */
export function resolveAnchoredTabOrder(
  cleanedGroupOrder: string[],
  existingUnifiedTabs: Tab[],
  groupId: string,
  unifiedTab: Tab,
  existingTerminalTab: Tab | null | undefined,
  requestedAfterTabId: string | undefined
): {
  nextGroupOrder: string[]
  nextUnifiedTabs: Tab[]
  resolvedAnchorId: string | undefined
} {
  const rawUnifiedTabs = existingTerminalTab
    ? existingUnifiedTabs
    : [...existingUnifiedTabs, unifiedTab]
  const anchor = requestedAfterTabId
    ? existingUnifiedTabs.find(
        (entry) =>
          entry.groupId === groupId &&
          entry.id !== unifiedTab.id &&
          (entry.id === requestedAfterTabId || entry.entityId === requestedAfterTabId) &&
          cleanedGroupOrder.includes(entry.id)
      )
    : undefined
  if (!anchor) {
    return {
      nextGroupOrder: dedupeTabOrder([...cleanedGroupOrder, unifiedTab.id]),
      nextUnifiedTabs: rawUnifiedTabs,
      resolvedAnchorId: undefined
    }
  }
  const nextGroupOrder = insertTabIdIntoOrder(
    cleanedGroupOrder,
    existingUnifiedTabs,
    unifiedTab.id,
    unifiedTab.isPinned === true,
    anchor.id
  )
  return {
    nextGroupOrder,
    nextUnifiedTabs: applyTabOrderSortValues(rawUnifiedTabs, nextGroupOrder),
    resolvedAnchorId: anchor.id
  }
}

/** Repair every group before adding a new tab so inactive/background creation cannot revive stale focus. */
export function pruneOrphanTerminalGroups(
  groups: TabGroup[],
  orphanTerminalIds: ReadonlySet<string>
): TabGroup[] {
  if (orphanTerminalIds.size === 0) {
    return groups
  }
  return groups.map((entry) => {
    const tabOrder = dedupeTabOrder(entry.tabOrder).filter((tabId) => !orphanTerminalIds.has(tabId))
    const recentTabIds = sanitizeRecentTabIds(entry.recentTabIds, tabOrder)
    const replacedActiveTabId = Boolean(
      entry.activeTabId && orphanTerminalIds.has(entry.activeTabId)
    )
    const fallbackActiveTabId = recentTabIds.at(-1) ?? tabOrder[0] ?? null
    const activeTabId = replacedActiveTabId ? fallbackActiveTabId : entry.activeTabId
    return {
      ...entry,
      activeTabId,
      tabOrder,
      recentTabIds:
        replacedActiveTabId && activeTabId
          ? pushRecentTabId(recentTabIds, activeTabId)
          : recentTabIds
    }
  })
}

/** The active workspace, active group, and that group's active tab: unchanged when main only adds a tab or split group. */
export const focusedSelectionKey = focusedTabSelectionKey

/** True when a tab create carries no window-only startup queues or immediate local mutations and can go main-first. */
export function canCreateTabMainFirst(options: CreateTabOptions): boolean {
  return (
    !options?.initialPtyId &&
    !options?.pendingStartup &&
    !options?.initialCwd &&
    !options?.automaticResumeClaim &&
    !options?.agentLaunchPane &&
    !options?.pendingActivationSpawn &&
    !options?.mirroredHostTab &&
    !options?.drawLocally
  )
}

/** Build main's `createTerminalTab` command for an in-group create without mutating the store. */
export function buildMainFirstTerminalTabCreateCommand(
  state: AppState,
  worktreeId: string,
  targetGroupId: string | undefined,
  draft: { tab: TerminalTab; initialLeafId: string; usedOrdinals?: number[] },
  options: CreateTabOptions
): CommandOf<'createTerminalTab'> & { tabId: string; leafId: string } {
  const worktreeGroups = state.groupsByWorktree[worktreeId]
  const validTargetGroupId =
    targetGroupId && worktreeGroups?.some((group) => group.id === targetGroupId)
      ? targetGroupId
      : undefined
  const groupId =
    validTargetGroupId ?? state.activeGroupIdByWorktree[worktreeId] ?? worktreeGroups?.[0]?.id
  const existingUnifiedTabs = state.unifiedTabsByWorktree[worktreeId] ?? []
  const targetGroup = groupId ? worktreeGroups?.find((group) => group.id === groupId) : undefined
  const anchor =
    options?.afterTabId && targetGroup
      ? existingUnifiedTabs.find(
          (entry) =>
            entry.groupId === targetGroup.id &&
            entry.id !== draft.tab.id &&
            (entry.id === options.afterTabId || entry.entityId === options.afterTabId) &&
            targetGroup.tabOrder.includes(entry.id)
        )
      : undefined
  return {
    type: 'createTerminalTab',
    workspace: worktreeId,
    tabId: draft.tab.id,
    leafId: draft.initialLeafId,
    ...(groupId ? { groupId } : {}),
    ...(anchor ? { afterTabId: anchor.id } : {}),
    ...(options?.viewMode ? { viewMode: options.viewMode } : {}),
    ...(draft.tab.quickCommandLabel?.trim()
      ? { quickCommandLabel: draft.tab.quickCommandLabel.trim() }
      : {}),
    createdAt: draft.tab.createdAt,
    ...(draft.usedOrdinals?.length ? { usedOrdinals: draft.usedOrdinals } : {}),
    creation: mainFirstTerminalCreationFields(draft.tab)
  }
}

/** Build main's `createTerminalTab` split command without mutating the store; null if the split target is absent. */
export function buildSplitTerminalTabCreateCommand(
  state: AppState,
  worktreeId: string,
  split: TabSplitTarget,
  splitGroupId: string,
  draft: { tab: TerminalTab; initialLeafId: string; usedOrdinals?: number[] },
  viewMode?: NonNullable<CreateTabOptions>['viewMode']
): (CommandOf<'createTerminalTab'> & { tabId: string; leafId: string }) | null {
  const splitEntries = splitGroupEntries(
    state,
    worktreeId,
    split,
    emptySplitGroup(worktreeId, splitGroupId)
  )
  const groupSplit = newGroupSplitIn(
    state,
    worktreeId,
    splitEntries.groups,
    splitEntries.layout,
    splitGroupId,
    draft.tab.id
  )
  if (!groupSplit) {
    return null
  }
  return {
    type: 'createTerminalTab',
    workspace: worktreeId,
    tabId: draft.tab.id,
    leafId: draft.initialLeafId,
    groupId: splitGroupId,
    ...groupSplit,
    ...(viewMode ? { viewMode } : {}),
    ...(draft.tab.quickCommandLabel?.trim()
      ? { quickCommandLabel: draft.tab.quickCommandLabel.trim() }
      : {}),
    createdAt: draft.tab.createdAt,
    ...(draft.usedOrdinals?.length ? { usedOrdinals: draft.usedOrdinals } : {}),
    creation: mainFirstTerminalCreationFields(draft.tab)
  }
}
