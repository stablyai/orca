import { ownWorkspaceEntries } from '@/lib/workspace/ownership/own-workspace-entries'
import { emitNativeChatToggled } from '@/lib/agent-session/telemetry/native-chat-telemetry'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import type { AppState, AppStoreGet, AppStoreSet } from '../../types'
import type { TabsSlice } from './tabs-slice-contract'
import { findTabAndWorktree, patchTab, patchTabLabels, updateGroup } from './tab-group-state'
import {
  dedupeTabOrder,
  reorderProjectedTabOrder
} from '../../../../../shared/workspace-layout/tab-groups/tab-order'
import { mirrorTabViewModeToHost, patchTerminalTabRow } from './tabs-host-mirroring'
import { sendTabChangeToLayoutOwner } from '../../terminals/tabs/presentation/tab-change-through-layout-owner'
import { sendTabOrderToLayoutOwner } from './tab-order-layout-owner'
// oxfmt-ignore
import { replaceRecordEntries, replaceTabBuckets } from '../../record-transitions/keyed-record-transitions'

function oppositeViewMode(mode: 'terminal' | 'chat'): 'terminal' | 'chat' {
  return mode === 'chat' ? 'terminal' : 'chat'
}

function isCustomTerminalTab(state: AppState, tabId: string): boolean {
  const found = findTabAndWorktree(state.unifiedTabsByWorktree, tabId)
  if (!found || found.tab.contentType !== 'terminal') {
    return false
  }
  return Boolean(
    (state.tabsByWorktree[found.worktreeId] ?? []).find((t) => t.id === found.tab.entityId)
      ?.customTerminalAgentId
  )
}

export function createTabsLabelActions(
  set: AppStoreSet,
  get: AppStoreGet
): Pick<
  TabsSlice,
  | 'reorderUnifiedTabs'
  | 'setTabLabel'
  | 'setTabLabels'
  | 'setTabViewMode'
  | 'toggleTabViewMode'
  | 'setTabCustomLabel'
  | 'setUnifiedTabColor'
> {
  function drawTabViewModeInStore(tabId: string, mode: 'terminal' | 'chat'): void {
    set((state) => {
      if (mode === 'chat' && isCustomTerminalTab(state, tabId)) {
        return state
      }
      const tabPatch = patchTab(state.unifiedTabsByWorktree, tabId, { viewMode: mode })
      const rowPatch = patchTerminalTabRow(state.tabsByWorktree, tabId, { viewMode: mode })
      if (!tabPatch && !rowPatch.tabsByWorktree) {
        return state
      }
      return {
        ...tabPatch,
        // Recovery reads terminal rows; mirror viewMode there to match host sync.
        ...rowPatch
      }
    })
  }

  function setTabViewModeHere(tabId: string, mode: 'terminal' | 'chat'): void {
    if (mode === 'chat' && isCustomTerminalTab(get(), tabId)) {
      return
    }
    drawTabViewModeInStore(tabId, mode)
    mirrorTabViewModeToHost(get(), tabId, mode)
  }

  // Why: launchAgent lives on the legacy terminal tab (keyed by entityId); toggle telemetry attributes by it.
  function launchAgentOf(state: AppState, worktreeId: string, entityId: string): TuiAgent | null {
    return (
      (state.tabsByWorktree[worktreeId] ?? []).find((terminal) => terminal.id === entityId)
        ?.launchAgent ?? null
    )
  }

  /** `to`: the mode main switched to, which a frame may already show. */
  function toggleTabViewModeHere(tabId: string, to?: 'terminal' | 'chat'): void {
    let toggled: {
      from: 'terminal' | 'chat'
      to: 'terminal' | 'chat'
      agent: TuiAgent | null
    } | null = null
    set((state) => {
      const found = findTabAndWorktree(state.unifiedTabsByWorktree, tabId)
      if (!found) {
        return state
      }
      // Why: viewMode defaults to 'terminal' for legacy/missing, so the first toggle flips to 'chat'.
      const fromMode: 'terminal' | 'chat' = to
        ? oppositeViewMode(to)
        : found.tab.viewMode === 'chat'
          ? 'chat'
          : 'terminal'
      const nextMode = oppositeViewMode(fromMode)
      if (nextMode === 'chat' && isCustomTerminalTab(state, tabId)) {
        return state
      }
      const agent = launchAgentOf(state, found.worktreeId, found.tab.entityId)
      toggled = { from: fromMode, to: nextMode, agent }
      return {
        ...patchTab(state.unifiedTabsByWorktree, tabId, { viewMode: nextMode }),
        ...patchTerminalTabRow(state.tabsByWorktree, tabId, { viewMode: nextMode })
      }
    })
    // Why: emit after the state write so the event reflects the committed mode.
    const committed = toggled as {
      from: 'terminal' | 'chat'
      to: 'terminal' | 'chat'
      agent: TuiAgent | null
    } | null
    if (committed) {
      emitNativeChatToggled(committed)
      mirrorTabViewModeToHost(get(), tabId, committed.to)
    }
  }

  /** Tab-bar id → the mode last sent to main and not yet answered: a toggle flips from that. */
  const viewModeSent = new Map<string, { mode: 'terminal' | 'chat' }>()

  /** `shown`: the switch's own effects once main's frame draws it. */
  function sendViewMode(
    tabId: string,
    mode: 'terminal' | 'chat',
    local: () => void,
    shown?: () => void
  ): boolean {
    const state = get()
    if (mode === 'chat' && isCustomTerminalTab(state, tabId)) {
      return true
    }
    // Why an object: only this send's answer clears its entry, not an earlier send's of the same mode.
    const entry = { mode }
    const settle = (): void => {
      if (viewModeSent.get(tabId) === entry) {
        viewModeSent.delete(tabId)
      }
    }
    const sent = sendTabChangeToLayoutOwner(
      state,
      findTabAndWorktree(state.unifiedTabsByWorktree, tabId)?.tab,
      (id) => ({ type: 'setTabProps', tabId: id, viewMode: mode }),
      () => {
        settle()
        local()
      },
      {
        drawAhead: () => drawTabViewModeInStore(tabId, mode),
        shown: () => {
          settle()
          shown?.()
        },
        refused: settle
      }
    )
    if (sent) {
      viewModeSent.set(tabId, entry)
    }
    return sent
  }

  function sendViewModeToggle(tabId: string): boolean {
    const found = findTabAndWorktree(get().unifiedTabsByWorktree, tabId)
    const shown = found?.tab.viewMode
    const from = viewModeSent.get(tabId)?.mode ?? (shown === 'chat' ? 'chat' : 'terminal')
    const to = oppositeViewMode(from)
    return sendViewMode(
      tabId,
      to,
      () => toggleTabViewModeHere(tabId, to),
      () =>
        emitNativeChatToggled({
          from,
          to,
          agent: found ? launchAgentOf(get(), found.worktreeId, found.tab.entityId) : null
        })
    )
  }

  return {
    reorderUnifiedTabs: (groupId, tabIds, opts) => {
      const reorderHere = (): void => {
        let reordered = false
        set((state) => {
          for (const [worktreeId, groups] of ownWorkspaceEntries(state.groupsByWorktree)) {
            const group = groups.find((candidate) => candidate.id === groupId)
            if (!group) {
              continue
            }
            // Projected orders own placement; only complete local orders own membership.
            const nextTabOrder = opts?.projectedMoveTabId
              ? reorderProjectedTabOrder(group.tabOrder, tabIds, opts.projectedMoveTabId)
              : dedupeTabOrder(tabIds)
            if (nextTabOrder === group.tabOrder) {
              return state
            }
            reordered = true
            const orderMap = new Map(nextTabOrder.map((id, index) => [id, index]))
            return {
              groupsByWorktree: replaceRecordEntries(state.groupsByWorktree, [
                [worktreeId, updateGroup(groups, { ...group, tabOrder: nextTabOrder })]
              ]),
              unifiedTabsByWorktree: replaceTabBuckets(state.unifiedTabsByWorktree, [
                [
                  worktreeId,
                  (state.unifiedTabsByWorktree[worktreeId] ?? []).map((tab) => {
                    const sortOrder = orderMap.get(tab.id)
                    return sortOrder === undefined ? tab : { ...tab, sortOrder }
                  })
                ]
              ])
            }
          }
          return state
        })
        if (reordered && opts?.recordInteraction !== false) {
          get().recordFeatureInteraction?.('terminal-tabs')
        }
      }
      // Main reorders the group first and its frame draws the new order.
      if (!opts?.layoutOwnerHandled) {
        const state = get()
        for (const [worktreeId, groups] of ownWorkspaceEntries(state.groupsByWorktree)) {
          const group = groups.find((candidate) => candidate.id === groupId)
          if (!group) {
            continue
          }
          const nextTabOrder = opts?.projectedMoveTabId
            ? reorderProjectedTabOrder(group.tabOrder, tabIds, opts.projectedMoveTabId)
            : dedupeTabOrder(tabIds)
          if (nextTabOrder === group.tabOrder) {
            return
          }
          const shown =
            opts?.recordInteraction === false
              ? undefined
              : () => get().recordFeatureInteraction?.('terminal-tabs')
          if (
            sendTabOrderToLayoutOwner(
              state,
              groupId,
              { worktreeId, from: group.tabOrder, to: nextTabOrder },
              reorderHere,
              shown
            )
          ) {
            return
          }
          break
        }
      }
      reorderHere()
    },

    setTabLabel: (tabId, label) => {
      set((state) => patchTab(state.unifiedTabsByWorktree, tabId, { label }) ?? state)
    },

    setTabLabels: (updates) => {
      if (updates.length === 0) {
        return
      }
      set((state) => patchTabLabels(state.unifiedTabsByWorktree, updates) ?? state)
    },

    setTabViewMode: (tabId, mode) => {
      const local = (): void => setTabViewModeHere(tabId, mode)
      // Main switches its copy first, then the window shows the same mode.
      if (!sendViewMode(tabId, mode, local)) {
        local()
      }
    },

    toggleTabViewMode: (tabId) => {
      // As setTabViewMode, with the mode chosen before main is asked.
      if (!sendViewModeToggle(tabId)) {
        toggleTabViewModeHere(tabId)
      }
    },

    setTabCustomLabel: (tabId, label, opts) => {
      const exists = get().getTab(tabId) !== null
      set((state) => patchTab(state.unifiedTabsByWorktree, tabId, { customLabel: label }) ?? state)
      if (exists && opts?.recordInteraction !== false) {
        get().recordFeatureInteraction?.('terminal-tabs')
      }
    },

    setUnifiedTabColor: (tabId, color, opts) => {
      const exists = get().getTab(tabId) !== null
      set((state) => patchTab(state.unifiedTabsByWorktree, tabId, { color }) ?? state)
      if (exists && opts?.recordInteraction !== false) {
        get().recordFeatureInteraction?.('terminal-tabs')
      }
    }
  }
}
