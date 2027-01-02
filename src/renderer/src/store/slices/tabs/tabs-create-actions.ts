import { releaseUnreferencedEditorContent } from '../editor/tabs/editor-tab-retirement'
import { isEditorTabContentType } from '../editor/tabs/editor-tab-content-type'
import { replaceablePreviewTab } from '../editor/tabs/replaceable-preview-tab'
import { structuredLaunchSlotIds } from '@/lib/agent-session/launch/structured-agent-session-launch-persistence'
import { createNonSecureContextUuid as createBrowserUuid } from '#shared/identifiers/non-secure-context-uuid'
import { getActiveExecutionHostIdForWorktree } from '@/lib/workspace/ownership/unified-tab-host-ownership'
import type { Tab, TabGroup } from '#shared/workspace-layout/tab-groups/tab-types'
import type { TabsSlice } from './tabs-slice-contract'
import { buildActiveSurfacePatch } from './tabs-surface'
import { ensureWorktreeGroup, findGroupForTab, updateGroup } from './tab-group-state'
import { recordRecentTabActivation, sanitizeRecentTabIds } from './tab-selection-history'
import {
  applyTabOrderSortValues,
  canReplacePreviewContentType,
  dedupeTabOrder,
  insertTabIdIntoOrder
} from '#shared/workspace-layout/tab-groups/tab-order'
import { resolveUnifiedTabCreatePlacement } from './tabs-create-placement'
import { emptySplitGroup, insertSplitGroup, splitGroupEntries } from './tabs-group-actions'
import { folderWorkspaceToWorktree } from '#shared/folder-workspaces/folder-workspace-worktree'
import { createdTabPreviewFlag } from './tab-preview-flag'
import { selectFolderWorkspaces } from '../../workspaces/catalog/workspace-record-fields'
import {
  replaceRecordEntries,
  replaceTabBuckets
} from '../../record-transitions/keyed-record-transitions'
import type { AppStoreGet, AppStoreSet } from '../../types'
import { resolveAutoPlacementGroupId } from './lone-pane-split-source'

export function createTabsCreateActions(
  set: AppStoreSet,
  get: AppStoreGet
): Pick<TabsSlice, 'createUnifiedTab' | 'createUnifiedTabInSplit'> {
  return {
    createUnifiedTab: (worktreeId, contentType, init) => {
      // Why: automatic placement — beside a lone pane, or opposite the focused one of two.
      // Why afterTabId too: an anchor tab is placement intent of its own, like a named group.
      const besideGroupId =
        init?.placementFixed || init?.afterTabId || init?.split
          ? null
          : resolveAutoPlacementGroupId(get(), worktreeId, init?.targetGroupId, contentType)
      const targetGroupId = besideGroupId ?? init?.targetGroupId
      const id = init?.id ?? createBrowserUuid()
      const splitGroupId = init?.split ? createBrowserUuid() : undefined
      let replacedEditorId: string | undefined
      let created!: Tab
      set((current) => {
        init?.validatePlacement?.(current)
        // Every write below lands on this worktree's entries, so each record is built once at the end.
        const split =
          init?.split && splitGroupId
            ? splitGroupEntries(
                current,
                worktreeId,
                init.split,
                emptySplitGroup(worktreeId, splitGroupId)
              )
            : null
        const worktreeGroups = split ? split.groups : current.groupsByWorktree[worktreeId]
        const worktreeActiveGroupId =
          split?.activeGroupId ?? current.activeGroupIdByWorktree[worktreeId]
        const existingTabs = current.unifiedTabsByWorktree[worktreeId] ?? []
        const placement = resolveUnifiedTabCreatePlacement({
          groups: worktreeGroups ?? [],
          tabs: existingTabs,
          activeGroupId: worktreeActiveGroupId,
          targetGroupId: splitGroupId ?? targetGroupId,
          afterTabId: init?.afterTabId,
          executionHostId: init?.executionHostId,
          lookupWorktrees: () =>
            [
              ...(current.allWorktrees?.() ?? []),
              ...(selectFolderWorkspaces(current) ?? []).map(folderWorkspaceToWorktree)
            ].filter((worktree) => worktree.id === worktreeId)
        })
        const { group, created: groupCreated } = ensureWorktreeGroup(
          worktreeGroups,
          worktreeId,
          placement.groupId
        )
        const nextActiveGroupId = groupCreated ? group.id : split?.activeGroupId

        let nextTabs = existingTabs
        let nextOrder = dedupeTabOrder(group.tabOrder)
        let replacedTabId: string | undefined
        if (init?.isPreview) {
          const existingPreview = replaceablePreviewTab(current, existingTabs, group.id, (tab) =>
            canReplacePreviewContentType(contentType, tab.contentType)
          )
          if (existingPreview) {
            if (isEditorTabContentType(existingPreview.contentType)) {
              replacedEditorId = existingPreview.entityId
            }
            replacedTabId = existingPreview.id
            nextTabs = existingTabs.filter((tab) => tab.id !== existingPreview.id)
            nextOrder = nextOrder.filter((tabId) => tabId !== existingPreview.id)
          }
        }

        const shouldActivate = init?.activate ?? true
        const recordsFocus = shouldActivate && init?.recordFocus !== false
        const createdAt = Date.now()
        const executionHostId =
          init?.executionHostId ?? getActiveExecutionHostIdForWorktree(current, worktreeId)
        // Why: preview replacement may have removed the anchor; the order then appends in-partition.
        nextOrder =
          contentType === 'agent-session' &&
          nextOrder.includes(id) &&
          structuredLaunchSlotIds(worktreeId, group.id).has(id)
            ? nextOrder
            : insertTabIdIntoOrder(
                nextOrder,
                nextTabs,
                id,
                init?.isPinned === true,
                placement.anchorTabId
              )
        const insertedIndex = nextOrder.indexOf(id)
        // Preview replacement may leave sortOrder gaps; renumber even on append to prevent collisions.
        nextTabs = applyTabOrderSortValues(nextTabs, nextOrder)
        created = {
          id,
          entityId: init?.entityId ?? id,
          groupId: group.id,
          worktreeId,
          ...(executionHostId ? { executionHostId } : {}),
          contentType,
          ...(init?.agentSessionAgent ? { agentSessionAgent: init.agentSessionAgent } : {}),
          label:
            init?.label ??
            (contentType === 'terminal' ? `Terminal ${existingTabs.length + 1}` : id),
          ...(init?.generatedLabel !== undefined ? { generatedLabel: init.generatedLabel } : {}),
          ...(init?.quickCommandLabel !== undefined
            ? { quickCommandLabel: init.quickCommandLabel }
            : {}),
          customLabel: init?.customLabel ?? null,
          color: init?.color ?? null,
          sortOrder: insertedIndex,
          createdAt,
          // Why: creating an active tab is a focus event; Cmd+J recency reads lastFocusedAt.
          ...(recordsFocus ? { lastFocusedAt: createdAt } : {}),
          ...createdTabPreviewFlag(init?.isPreview),
          isPinned: init?.isPinned
        }

        const nextActiveTabId =
          shouldActivate || init?.showInGroup || group.activeTabId === replacedTabId
            ? created.id
            : (group.activeTabId ?? created.id)
        const sanitizedRecent = sanitizeRecentTabIds(group.recentTabIds, nextOrder)
        // Automation-created browsers paint without stealing the visible group selection.
        const nextRecent = shouldActivate
          ? recordRecentTabActivation(group.recentTabIds, nextOrder, group.activeTabId, created.id)
          : sanitizedRecent
        // The split insert and ensureGroup touch only this workspace.
        return {
          unifiedTabsByWorktree: replaceTabBuckets(current.unifiedTabsByWorktree, [
            [worktreeId, [...nextTabs, created]]
          ]),
          groupsByWorktree: replaceRecordEntries(current.groupsByWorktree, [
            [
              worktreeId,
              updateGroup(groupCreated ? [group] : (worktreeGroups ?? []), {
                ...group,
                activeTabId: nextActiveTabId,
                tabOrder: nextOrder,
                recentTabIds: nextRecent
              })
            ]
          ]),
          activeGroupIdByWorktree: nextActiveGroupId
            ? replaceRecordEntries(current.activeGroupIdByWorktree, [
                [worktreeId, nextActiveGroupId]
              ])
            : current.activeGroupIdByWorktree,
          layoutByWorktree: replaceRecordEntries(current.layoutByWorktree, [
            [
              worktreeId,
              split
                ? split.layout
                : // A created group is the workspace's only group, so any layout left over (its
                  // groups closed under another owner, e.g. a remote host's mirrored tabs) points
                  // at groups that no longer exist. Keeping it hides the new tab: an empty strip
                  // and a 0-size pane until a workspace switch rebuilds the layout.
                  ((groupCreated ? undefined : current.layoutByWorktree[worktreeId]) ?? {
                    type: 'leaf',
                    groupId: group.id
                  })
            ]
          ])
        }
      })
      if (replacedEditorId) {
        releaseUnreferencedEditorContent(get, replacedEditorId)
      }
      // Why: the group was minted unfocused (a host snapshot reads an activated empty group as a
      // pane), so focus lands here — focusGroup also emits the active-surface patch.
      if (besideGroupId && (init?.activate ?? true)) {
        get().focusGroup(worktreeId, besideGroupId)
      }
      if (init?.recordInteraction !== false) {
        get().recordFeatureInteraction?.('terminal-tabs')
      }
      if (splitGroupId) {
        get().recordFeatureInteraction?.('terminal-panes')
      }
      return created
    },

    createUnifiedTabInSplit: (worktreeId, contentType, target, init) => {
      const id = init?.id ?? createBrowserUuid()
      const newGroupId = createBrowserUuid()
      let created: Tab | null = null
      let moved = false
      set((state) => {
        const sourceGroup = findGroupForTab(
          state.groupsByWorktree,
          worktreeId,
          target.sourceGroupId
        )
        if (!sourceGroup) {
          return state
        }
        const existingTabs = state.unifiedTabsByWorktree[worktreeId] ?? []
        const shouldActivate = init?.activate ?? true
        const createdAt = Date.now()
        const executionHostId =
          init?.executionHostId ?? getActiveExecutionHostIdForWorktree(state, worktreeId)
        const createdTab: Tab = {
          id,
          entityId: init?.entityId ?? id,
          groupId: newGroupId,
          worktreeId,
          ...(executionHostId ? { executionHostId } : {}),
          contentType,
          ...(init?.agentSessionAgent ? { agentSessionAgent: init.agentSessionAgent } : {}),
          label:
            init?.label ??
            (contentType === 'terminal' ? `Terminal ${existingTabs.length + 1}` : id),
          ...(init?.generatedLabel !== undefined ? { generatedLabel: init.generatedLabel } : {}),
          ...(init?.quickCommandLabel !== undefined
            ? { quickCommandLabel: init.quickCommandLabel }
            : {}),
          customLabel: init?.customLabel ?? null,
          color: init?.color ?? null,
          sortOrder: 0,
          createdAt,
          // Why: creating an active tab is a focus event; Cmd+J recency reads lastFocusedAt.
          ...(shouldActivate ? { lastFocusedAt: createdAt } : {}),
          ...createdTabPreviewFlag(init?.isPreview),
          isPinned: init?.isPinned
        }
        const newGroup: TabGroup = {
          id: newGroupId,
          worktreeId,
          activeTabId: id,
          tabOrder: [id],
          recentTabIds: shouldActivate ? [id] : []
        }
        created = createdTab
        const nextUnifiedTabsByWorktree = replaceTabBuckets(state.unifiedTabsByWorktree, [
          [worktreeId, [...existingTabs, createdTab]]
        ])
        const {
          groupsByWorktree: nextGroupsByWorktree,
          layoutByWorktree: nextLayoutByWorktree,
          activeGroupIdByWorktree: nextActiveGroupIdByWorktree
        } = insertSplitGroup(state, worktreeId, { ...target, activate: shouldActivate }, newGroup)
        moved = true
        return {
          unifiedTabsByWorktree: nextUnifiedTabsByWorktree,
          groupsByWorktree: nextGroupsByWorktree,
          layoutByWorktree: nextLayoutByWorktree,
          activeGroupIdByWorktree: nextActiveGroupIdByWorktree,
          ...(shouldActivate && state.activeWorktreeId === worktreeId
            ? buildActiveSurfacePatch(
                {
                  ...state,
                  unifiedTabsByWorktree: nextUnifiedTabsByWorktree,
                  groupsByWorktree: nextGroupsByWorktree,
                  layoutByWorktree: nextLayoutByWorktree,
                  activeGroupIdByWorktree: nextActiveGroupIdByWorktree
                },
                worktreeId,
                newGroupId
              )
            : {})
        }
      })
      if (created && init?.recordInteraction !== false) {
        get().recordFeatureInteraction?.('terminal-tabs')
      }
      if (moved && init?.recordInteraction !== false) {
        get().recordFeatureInteraction?.('tab-splits')
      }
      return created
    }
  }
}
