import { warnIfZCodeCannotOpenSession } from '@/components/terminal-pane/provider-notices/zcode-capability/zcode-missing-tui-notice'
import { focusTerminalTabSurface } from '@/components/terminal-pane/input/focus/focus-terminal-tab-surface'
import { clearWorktreeSleepIntent } from '@/lib/workspace/sleep/worktree-sleep-intent'
import { singlePaneLayoutSnapshot } from '../../layout/terminal-single-pane-layout'
import { buildOrphanTerminalCompanionCleanupPatch } from '../../retirement/terminal-orphan-cleanup'
import {
  ensureWorktreeGroup,
  findTabByEntityInGroup,
  updateGroup
} from '../../../slices/tabs/tab-group-state'
import { pushRecentTabId, sanitizeRecentTabIds } from '../../../slices/tabs/tab-selection-history'
import { dedupeTabOrder } from '../../../../../../shared/workspace-layout/tab-groups/tab-order'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../../shared/identifiers/non-secure-context-uuid'
import { emptySplitGroup, splitGroupEntries } from '../../../slices/tabs/tabs-group-actions'
import { ownsGlobalSelection } from '../../../workspaces/selection/global-selection-owner'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../../shared/workspace-layout/layout-owner-switch'
import {
  createSplitTerminalTabInLayoutOwner,
  recordCreatedTerminalTabInLayoutOwner,
  terminalTabCreateCommand
} from './terminal-tab-create-through-layout-owner'
import { normalizeTabStartupCommand } from './terminal-startup-queues'
import {
  replaceRecordEntries,
  replaceTabBuckets
} from '../../../record-transitions/keyed-record-transitions'
import { applyRecordOperations } from './terminal-companion-record-operations'
import {
  buildSplitTerminalTabCreateCommand,
  buildTerminalTabDraft,
  buildUnifiedTerminalTab,
  canCreateSplitTabMainFirst,
  focusedSelectionKey,
  type ReservedTerminalTabIds
} from './terminal-tab-draft'
import type { TerminalTab } from '../../../../../../shared/workspace-layout/terminal-tab-types'
import type { TerminalSlice, TerminalStoreGet, TerminalStoreSet } from '../../terminal-state'

export function createTerminalTabCreationActions(
  set: TerminalStoreSet,
  get: TerminalStoreGet
): Pick<TerminalSlice, 'createTab'> {
  return {
    createTab: (worktreeId, targetGroupId, shellOverride, options) => {
      let tab!: TerminalTab
      const split = options?.split
      const splitGroupId = split ? createBrowserUuid() : undefined
      const shouldActivate = options?.activate !== false
      const shouldRecordInteraction =
        options?.recordInteraction ?? (!options?.pendingActivationSpawn && !options?.initialPtyId)
      const recordInteractions = (): void => {
        if (shouldRecordInteraction) {
          get().recordFeatureInteraction?.('terminal-tabs')
        }
        if (splitGroupId) {
          get().recordFeatureInteraction?.('terminal-panes')
        }
      }
      const focusIfActive = (tabId: string): void => {
        if (
          shouldActivate &&
          ownsGlobalSelection(get(), worktreeId) &&
          typeof window !== 'undefined' &&
          typeof requestAnimationFrame === 'function'
        ) {
          focusTerminalTabSurface(tabId)
        }
      }
      const drawHere = (recordInMain: boolean, reserved?: ReservedTerminalTabIds): TerminalTab => {
        set((current) => {
          const s = current
          // The split's per-worktree group, layout and focus; each record is built once in the patch below.
          const splitEntries =
            split && splitGroupId
              ? splitGroupEntries(
                  current,
                  worktreeId,
                  split,
                  emptySplitGroup(worktreeId, splitGroupId)
                )
              : null
          const worktreeGroups = splitEntries?.groups ?? current.groupsByWorktree[worktreeId]
          const worktreeActiveGroupId =
            splitEntries?.activeGroupId ?? current.activeGroupIdByWorktree[worktreeId]
          const worktreeLayout = splitEntries?.layout ?? current.layoutByWorktree[worktreeId]
          const requestedGroupId = splitGroupId ?? targetGroupId
          const draft = buildTerminalTabDraft(s, worktreeId, shellOverride, options, reserved)
          const { orphanTerminalIds, existing, initialLeafId, folder, facts } = draft
          tab = draft.tab
          const { id } = tab
          // Seam records are built once below from the orphan IDs; this cleans only the orphans' caches.
          const orphanCleanupPatch = buildOrphanTerminalCompanionCleanupPatch(
            s,
            worktreeId,
            orphanTerminalIds
          )
          if (options?.launchAgent === 'zcode') {
            // Why here: this is where a ZCode launch is first known, and it runs before the
            // pane connects, so the explanation can beat the stack trace to the screen.
            void warnIfZCodeCannotOpenSession()
          }
          const validTargetGroupId =
            requestedGroupId && worktreeGroups?.some((group) => group.id === requestedGroupId)
              ? requestedGroupId
              : undefined
          // Per-worktree group result; the records are built once in the patch below.
          const { group, created: createdGroup } = ensureWorktreeGroup(
            worktreeGroups,
            worktreeId,
            validTargetGroupId ?? worktreeActiveGroupId
          )
          const nextActiveGroupId =
            shouldActivate && validTargetGroupId
              ? validTargetGroupId
              : createdGroup
                ? group.id
                : worktreeActiveGroupId
          const existingUnifiedTabs = s.unifiedTabsByWorktree[worktreeId] ?? []
          const existingTerminalTab = findTabByEntityInGroup(
            s.unifiedTabsByWorktree,
            worktreeId,
            group.id,
            id,
            'terminal'
          )
          const groupsForWorktree = createdGroup ? [group] : (worktreeGroups ?? [])
          const cleanedGroups =
            orphanTerminalIds.size === 0
              ? groupsForWorktree
              : groupsForWorktree.map((entry) => {
                  // Why: repair every group before adding the new tab, or inactive/background creation can revive stale focus.
                  const tabOrder = dedupeTabOrder(entry.tabOrder).filter(
                    (tabId) => !orphanTerminalIds.has(tabId)
                  )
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
          const cleanedTargetGroup = cleanedGroups.find((entry) => entry.id === group.id) ?? group
          const cleanedGroupOrder = dedupeTabOrder(cleanedTargetGroup.tabOrder).filter(
            (tabId) => !orphanTerminalIds.has(tabId)
          )
          const unifiedTab =
            existingTerminalTab ??
            buildUnifiedTerminalTab(
              tab,
              group.id,
              cleanedGroupOrder.length,
              facts || folder ? (facts?.hostId ?? folder?.hostId) : undefined,
              options?.viewMode
            )
          const nextGroupOrder = dedupeTabOrder([...cleanedGroupOrder, unifiedTab.id])
          const nextRecent = shouldActivate
            ? pushRecentTabId(
                sanitizeRecentTabIds(group.recentTabIds, nextGroupOrder),
                unifiedTab.id
              )
            : sanitizeRecentTabIds(cleanedTargetGroup.recentTabIds, nextGroupOrder)
          const cleanedActiveTabIdForWorktree = orphanCleanupPatch.activeTabIdByWorktree[worktreeId]
          const cleanedGroupActiveTabId =
            cleanedTargetGroup.activeTabId && !orphanTerminalIds.has(cleanedTargetGroup.activeTabId)
              ? cleanedTargetGroup.activeTabId
              : null
          const nextActiveTabIdForWorktree = shouldActivate
            ? tab.id
            : (cleanedActiveTabIdForWorktree ?? cleanedGroupActiveTabId ?? tab.id)
          // Against the updater's state: the orphan cleanup's per-tab deletes, in its order, then the created tab.
          const orphanDeletes = [...orphanTerminalIds].map((orphanId) => [orphanId, null] as const)
          return {
            ...orphanCleanupPatch,
            tabsByWorktree: replaceTabBuckets(current.tabsByWorktree, [
              [worktreeId, [...existing, tab]]
            ]),
            // Why: publish the unified tab atomically with the runtime tab so a transient legacy mount can't race the split host.
            unifiedTabsByWorktree: replaceTabBuckets(current.unifiedTabsByWorktree, [
              [
                worktreeId,
                existingTerminalTab ? existingUnifiedTabs : [...existingUnifiedTabs, unifiedTab]
              ]
            ]),
            groupsByWorktree: replaceRecordEntries(current.groupsByWorktree, [
              [
                worktreeId,
                updateGroup(cleanedGroups, {
                  ...cleanedTargetGroup,
                  activeTabId: shouldActivate
                    ? unifiedTab.id
                    : (cleanedGroupActiveTabId ?? unifiedTab.id),
                  tabOrder: nextGroupOrder,
                  recentTabIds: nextRecent
                })
              ]
            ]),
            activeGroupIdByWorktree: applyRecordOperations(current.activeGroupIdByWorktree, [
              [worktreeId, nextActiveGroupId ?? null]
            ]),
            layoutByWorktree: replaceRecordEntries(current.layoutByWorktree, [
              [worktreeId, worktreeLayout ?? { type: 'leaf', groupId: group.id }]
            ]),
            activeTabId:
              shouldActivate && ownsGlobalSelection(s, worktreeId)
                ? tab.id
                : orphanCleanupPatch.activeTabId,
            activeTabIdByWorktree: {
              ...orphanCleanupPatch.activeTabIdByWorktree,
              [worktreeId]: nextActiveTabIdForWorktree
            },
            ptyIdsByTabId: applyRecordOperations(current.ptyIdsByTabId, [
              ...orphanDeletes,
              [tab.id, options?.initialPtyId ? [options.initialPtyId] : []]
            ]),
            runtimePaneTitlesByTabId: applyRecordOperations(
              current.runtimePaneTitlesByTabId,
              orphanDeletes
            ),
            pendingStartupByTabId: applyRecordOperations(current.pendingStartupByTabId, [
              ...orphanDeletes,
              ...(options?.pendingStartup
                ? [[tab.id, normalizeTabStartupCommand(options.pendingStartup)] as const]
                : [])
            ]),
            pendingInitialCwdByTabId: applyRecordOperations(current.pendingInitialCwdByTabId, [
              ...orphanDeletes,
              ...(options?.initialCwd ? [[tab.id, options.initialCwd] as const] : [])
            ]),
            automaticAgentResumeClaimsByTabId: options?.automaticResumeClaim
              ? {
                  ...orphanCleanupPatch.automaticAgentResumeClaimsByTabId,
                  [tab.id]: options.automaticResumeClaim
                }
              : orphanCleanupPatch.automaticAgentResumeClaimsByTabId,
            terminalLayoutsByTabId: applyRecordOperations(current.terminalLayoutsByTabId, [
              ...orphanDeletes,
              [tab.id, singlePaneLayoutSnapshot(initialLeafId, options?.initialPtyId)]
            ])
          }
        })
        // Switch point: main writes the tab under these ids before any later command names it.
        if (ORCA_LAYOUT_OWNER_IS_MAIN && recordInMain) {
          recordCreatedTerminalTabInLayoutOwner(get(), terminalTabCreateCommand(get(), tab), {
            tab,
            store: { getState: get }
          })
        }
        if (options?.initialPtyId) {
          // Why: a tab born with a live PTY (CLI/runtime create) wakes the workspace like any other bind.
          clearWorktreeSleepIntent(worktreeId)
        }
        recordInteractions()
        return tab
      }
      // Switch point: split-with-new-terminal waits for main's frame instead of drawing ahead.
      if (
        ORCA_LAYOUT_OWNER_IS_MAIN &&
        split &&
        splitGroupId &&
        canCreateSplitTabMainFirst(options)
      ) {
        const state = get()
        const draft = buildTerminalTabDraft(state, worktreeId, shellOverride, options)
        const command = buildSplitTerminalTabCreateCommand(
          state,
          worktreeId,
          split,
          splitGroupId,
          draft,
          options?.viewMode
        )
        if (command) {
          if (options?.launchAgent === 'zcode') {
            void warnIfZCodeCannotOpenSession()
          }
          const reserved = { id: draft.tab.id, initialLeafId: draft.initialLeafId }
          const selectionAtSend = focusedSelectionKey(state, worktreeId)
          if (
            createSplitTerminalTabInLayoutOwner(state, command, {
              tab: draft.tab,
              store: { getState: get },
              onShown: () => {
                if (shouldActivate && focusedSelectionKey(get(), worktreeId) === selectionAtSend) {
                  get().setActiveTab(draft.tab.id)
                  focusIfActive(draft.tab.id)
                }
                recordInteractions()
              },
              drawHere: () => {
                drawHere(false, reserved)
                focusIfActive(draft.tab.id)
              }
            })
          ) {
            return draft.tab
          }
          return drawHere(true, reserved)
        }
      }
      return drawHere(true)
    }
  }
}
