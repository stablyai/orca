import { Activity, memo, Suspense, useCallback, useLayoutEffect, useMemo, useRef } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import type { Tab, TabGroup } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import { useAppStore } from '@/store'
import { useWindowBackdropActive } from '@/app-shell/appearance/window-backdrop'
import {
  structuredAgentSessionOwnerForTab,
  structuredAgentSessionTargetForHost
} from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { ActivityPortalContainer } from '@/components/ui/activity-portal-container'
import { RetainedPaneHost } from '../../../tab-group/retained-pane/RetainedPaneHost'
import { NativeChatComposerEditorOwner } from '../../composer/editor/native-chat-composer-editor-owner'
import { NativeChatHostOutageOwner } from '../../host-access/native-chat-host-outage-owner'
import { NativeChatPaneLifetime } from '../ownership/native-chat-pane-lifetime'
import { isStructuredTab } from '../../../../../../shared/agent-session/view/structured-agent-session-tab'
import { NativeChatViewTabContext } from '../ownership/native-chat-view-memory'
import {
  assignNativeChatSurfaceSlots,
  EMPTY_NATIVE_CHAT_SURFACE_SLOT_STATE,
  type NativeChatSurfaceSlotState,
  type ShownNativeChatSurfaceEntry,
  type StructuredAgentSessionTab
} from './native-chat-surface-slots'

const NativeChatView = lazy(() => import('../../NativeChatView'))

const EMPTY_UNIFIED_TABS: readonly Tab[] = []
const EMPTY_GROUPS: readonly TabGroup[] = []

function resolveShownEntries(
  worktreeId: string,
  unifiedTabs: readonly Tab[],
  groups: readonly TabGroup[],
  activeGroupId: string | undefined,
  owners: readonly (string | null)[],
  ownerOffset: number,
  options: { isActive: boolean; preparingHandoff: boolean; handoffId: string | null }
): { entries: ShownNativeChatSurfaceEntry[]; nextOffset: number } {
  if (unifiedTabs.length === 0 || groups.length === 0) {
    return { entries: [], nextOffset: ownerOffset }
  }
  const tabById = new Map<string, StructuredAgentSessionTab>()
  for (const tab of unifiedTabs) {
    if (isStructuredTab(tab)) {
      tabById.set(tab.id, tab)
    }
  }
  if (tabById.size === 0) {
    return { entries: [], nextOffset: ownerOffset }
  }
  const entries: ShownNativeChatSurfaceEntry[] = []
  const hasSplitGroups = groups.length > 1
  let offset = ownerOffset
  for (const group of groups) {
    if (!group.activeTabId) {
      continue
    }
    const tab = tabById.get(group.activeTabId)
    if (!tab) {
      continue
    }
    const owner = owners[offset++] ?? null
    if (!owner) {
      continue
    }
    entries.push({
      worktreeId,
      tab,
      groupId: group.id,
      owner,
      isActive: options.isActive,
      isFocusedGroup: options.isActive && group.id === activeGroupId,
      preparingHandoff: options.preparingHandoff,
      hasSplitGroups,
      handoffId: options.handoffId
    })
  }
  return { entries, nextOffset: offset }
}

function collectOwnersForWorktree(
  state: ReturnType<typeof useAppStore.getState>,
  worktreeId: string,
  owners: string[]
): void {
  const unifiedTabs = state.unifiedTabsByWorktree[worktreeId] ?? EMPTY_UNIFIED_TABS
  const groups = state.groupsByWorktree[worktreeId] ?? EMPTY_GROUPS
  if (unifiedTabs.length === 0 || groups.length === 0) {
    return
  }
  for (const group of groups) {
    if (!group.activeTabId) {
      continue
    }
    const tab = unifiedTabs.find((entry) => entry.id === group.activeTabId)
    if (!tab || !isStructuredTab(tab)) {
      continue
    }
    owners.push(structuredAgentSessionOwnerForTab(state, tab) ?? '')
  }
}

const NativeChatSurfaceSlot = memo(function NativeChatSurfaceSlot({
  entry
}: {
  entry: ShownNativeChatSurfaceEntry
}): React.JSX.Element | null {
  const { tab, groupId, owner, worktreeId, isActive, isFocusedGroup, preparingHandoff } = entry
  const focusGroup = useAppStore((state) => state.focusGroup)
  const focusOwningGroup = useCallback(
    (targetGroupId: string) => focusGroup(worktreeId, targetGroupId),
    [focusGroup, worktreeId]
  )
  const target = useMemo(() => structuredAgentSessionTargetForHost(owner), [owner])
  const effectsConnected = isActive || preparingHandoff
  const conversationKey = `${owner}:${tab.entityId}`
  const viewTab = useMemo(
    () => ({ tabId: tab.id, worktreeId: tab.worktreeId, conversation: conversationKey }),
    [tab.id, tab.worktreeId, conversationKey]
  )
  const backdropActive = useWindowBackdropActive()
  if (!target) {
    return null
  }
  return (
    <RetainedPaneHost
      groupId={groupId}
      isVisible={isActive}
      // Why not over a backdrop: dimming the translucent chat also dims its text.
      dimmed={entry.hasSplitGroups && !isFocusedGroup && !backdropActive}
      data-structured-agent-session-overlay-tab-id={tab.id}
      onFocusOwningGroup={focusOwningGroup}
    >
      <NativeChatViewTabContext value={viewTab}>
        <NativeChatPaneLifetime isVisible={effectsConnected} conversationKey={conversationKey}>
          <NativeChatHostOutageOwner target={target}>
            <NativeChatComposerEditorOwner>
              <ActivityPortalContainer visible={isActive}>
                <Activity mode={effectsConnected ? 'visible' : 'hidden'}>
                  <Suspense fallback={null}>
                    <NativeChatView
                      mode="structured"
                      tabId={tab.id}
                      groupId={groupId}
                      sessionId={tab.entityId}
                      agent={tab.agentSessionAgent}
                      isVisible={isActive}
                      isFocusedGroup={isFocusedGroup}
                      target={target}
                    />
                  </Suspense>
                </Activity>
              </ActivityPortalContainer>
            </NativeChatComposerEditorOwner>
          </NativeChatHostOutageOwner>
        </NativeChatPaneLifetime>
      </NativeChatViewTabContext>
    </RetainedPaneHost>
  )
})

function sameEntry(a: ShownNativeChatSurfaceEntry, b: ShownNativeChatSurfaceEntry): boolean {
  return (
    a.worktreeId === b.worktreeId &&
    a.tab === b.tab &&
    a.groupId === b.groupId &&
    a.owner === b.owner &&
    a.isActive === b.isActive &&
    a.isFocusedGroup === b.isFocusedGroup &&
    a.preparingHandoff === b.preparingHandoff &&
    a.hasSplitGroups === b.hasSplitGroups &&
    a.handoffId === b.handoffId
  )
}

const EMPTY_SELECTION: {
  activeTabs: readonly Tab[]
  activeGroups: readonly TabGroup[]
  activeGroupId: string | undefined
  pendingId: string | null
  handoffWorktreeId: string | null
  handoffTabs: readonly Tab[]
  handoffGroups: readonly TabGroup[]
  handoffActiveGroupId: string | undefined
  ownersKey: string
} = {
  activeTabs: EMPTY_UNIFIED_TABS,
  activeGroups: EMPTY_GROUPS,
  activeGroupId: undefined,
  pendingId: null,
  handoffWorktreeId: null,
  handoffTabs: EMPTY_UNIFIED_TABS,
  handoffGroups: EMPTY_GROUPS,
  handoffActiveGroupId: undefined,
  ownersKey: ''
}

const EMPTY_ENTRIES: ShownNativeChatSurfaceEntry[] = []

/**
 * Window-level owner of visible structured chat surfaces.
 * Keeps one mounted chat surface per visible chat pane slot and swaps props across switches
 * (including cross-workspace and bot-to-bot switches), while hidden chats render nothing.
 */
export const NativeChatSurfaceHost = memo(function NativeChatSurfaceHost({
  activeWorktreeId,
  isTerminalViewActive
}: {
  activeWorktreeId: string | null
  isTerminalViewActive: boolean
}): React.JSX.Element {
  const selection = useAppStore(
    useShallow((state) => {
      if (!isTerminalViewActive) {
        return EMPTY_SELECTION
      }
      const pendingId = state.activePendingCreationId ?? null
      const pending = pendingId ? state.pendingWorktreeCreations[pendingId] : undefined
      const handoffWorktreeId =
        pending?.chatInputHandedOff && pending.worktreeId ? pending.worktreeId : null
      const owners: string[] = []
      if (activeWorktreeId) {
        collectOwnersForWorktree(state, activeWorktreeId, owners)
      }
      if (handoffWorktreeId && handoffWorktreeId !== activeWorktreeId) {
        collectOwnersForWorktree(state, handoffWorktreeId, owners)
      }
      return {
        activeTabs: activeWorktreeId
          ? (state.unifiedTabsByWorktree[activeWorktreeId] ?? EMPTY_UNIFIED_TABS)
          : EMPTY_UNIFIED_TABS,
        activeGroups: activeWorktreeId
          ? (state.groupsByWorktree[activeWorktreeId] ?? EMPTY_GROUPS)
          : EMPTY_GROUPS,
        activeGroupId: activeWorktreeId
          ? state.activeGroupIdByWorktree[activeWorktreeId]
          : undefined,
        pendingId,
        handoffWorktreeId,
        handoffTabs:
          handoffWorktreeId && handoffWorktreeId !== activeWorktreeId
            ? (state.unifiedTabsByWorktree[handoffWorktreeId] ?? EMPTY_UNIFIED_TABS)
            : EMPTY_UNIFIED_TABS,
        handoffGroups:
          handoffWorktreeId && handoffWorktreeId !== activeWorktreeId
            ? (state.groupsByWorktree[handoffWorktreeId] ?? EMPTY_GROUPS)
            : EMPTY_GROUPS,
        handoffActiveGroupId:
          handoffWorktreeId && handoffWorktreeId !== activeWorktreeId
            ? state.activeGroupIdByWorktree[handoffWorktreeId]
            : undefined,
        ownersKey: owners.join('\n')
      }
    })
  )

  const shownEntries = useMemo(() => {
    if (!isTerminalViewActive) {
      return EMPTY_ENTRIES
    }
    const owners = selection.ownersKey
      ? selection.ownersKey.split('\n').map((owner) => owner || null)
      : []
    const entries: ShownNativeChatSurfaceEntry[] = []
    let offset = 0
    if (activeWorktreeId) {
      const isHandoffActive = selection.handoffWorktreeId === activeWorktreeId
      const resolved = resolveShownEntries(
        activeWorktreeId,
        selection.activeTabs,
        selection.activeGroups,
        selection.activeGroupId,
        owners,
        offset,
        {
          isActive: true,
          preparingHandoff: isHandoffActive,
          handoffId: isHandoffActive ? selection.pendingId : null
        }
      )
      entries.push(...resolved.entries)
      offset = resolved.nextOffset
    }
    if (selection.handoffWorktreeId && selection.handoffWorktreeId !== activeWorktreeId) {
      const resolved = resolveShownEntries(
        selection.handoffWorktreeId,
        selection.handoffTabs,
        selection.handoffGroups,
        selection.handoffActiveGroupId,
        owners,
        offset,
        {
          isActive: false,
          preparingHandoff: true,
          handoffId: selection.pendingId
        }
      )
      entries.push(...resolved.entries)
    }
    return entries
  }, [activeWorktreeId, isTerminalViewActive, selection])

  const prevEntriesRef = useRef<readonly ShownNativeChatSurfaceEntry[]>([])
  const stableEntries = useMemo(() => {
    const prev = prevEntriesRef.current
    if (
      prev.length === shownEntries.length &&
      prev.every((entry, index) => sameEntry(entry, shownEntries[index]!))
    ) {
      return prev
    }
    prevEntriesRef.current = shownEntries
    return shownEntries
  }, [shownEntries])

  const slotStateRef = useRef<NativeChatSurfaceSlotState>(EMPTY_NATIVE_CHAT_SURFACE_SLOT_STATE)
  const slotState = useMemo(
    () => assignNativeChatSurfaceSlots(slotStateRef.current, stableEntries),
    [stableEntries]
  )
  useLayoutEffect(() => {
    slotStateRef.current = slotState
  }, [slotState])

  return (
    <>
      {slotState.slots.map((slot) => (
        <NativeChatSurfaceSlot key={slot.slotId} entry={slot.entry} />
      ))}
    </>
  )
})
