import { Activity, memo, Suspense, useCallback, useMemo, useState } from 'react'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import type { Tab, TabGroup } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import { useAppStore } from '@/store'
import type { WorktreeRuntimeOwnerState } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import {
  sameStructuredAgentSessionOwnerInputs,
  snapshotStructuredAgentSessionOwnerInputs,
  structuredAgentSessionOwnerForTab,
  structuredAgentSessionTargetForHost
} from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { ActivityPortalContainer } from '@/components/ui/activity-portal-container'
import { takePendingChatPaneFlash } from '@/components/terminal-pane/input/focus/focused-pane-rim-flash'
import { RetainedPaneHost } from '../../../tab-group/retained-pane/RetainedPaneHost'
import { PaneCard } from '../../../tab-group/panel/PaneCard'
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
import { appStoreActions } from '@/store/actions'

const NativeChatView = lazy(() => import('../../NativeChatView'))

const EMPTY_UNIFIED_TABS: readonly Tab[] = []
const EMPTY_GROUPS: readonly TabGroup[] = []

function isStructuredAgentSessionTab(tab: Tab): tab is StructuredAgentSessionTab {
  return isStructuredTab(tab) && Boolean(tab.agentSessionAgent)
}

function resolveShownEntries(
  state: ReturnType<typeof useAppStore.getState>,
  worktreeId: string,
  unifiedTabs: readonly Tab[],
  groups: readonly TabGroup[],
  activeGroupId: string | undefined,
  options: {
    isActive: boolean
    /** Owns keyboard focus; a shown grid cell that isn't active never claims its focused group. */
    isFocused: boolean
    preparingHandoff: boolean
    handoffId: string | null
  },
  hintIndexes?: ReadonlyMap<string, number>
): {
  entries: ShownNativeChatSurfaceEntry[]
  needsOwnerInputs: boolean
  tabIndexes: Map<string, number>
} {
  const tabIndexes = new Map<string, number>()
  if (unifiedTabs.length === 0 || groups.length === 0) {
    return { entries: [], needsOwnerInputs: false, tabIndexes }
  }
  const wantedTabIds = new Set<string>()
  for (const group of groups) {
    if (group.activeTabId) {
      wantedTabIds.add(group.activeTabId)
    }
  }
  if (wantedTabIds.size === 0) {
    return { entries: [], needsOwnerInputs: false, tabIndexes }
  }
  const tabById = new Map<string, StructuredAgentSessionTab>()
  if (hintIndexes && hintIndexes.size > 0) {
    for (const tabId of wantedTabIds) {
      const hint = hintIndexes.get(tabId)
      if (hint === undefined || hint >= unifiedTabs.length) {
        continue
      }
      const candidate = unifiedTabs[hint]
      if (candidate?.id !== tabId) {
        continue
      }
      tabIndexes.set(tabId, hint)
      if (isStructuredAgentSessionTab(candidate)) {
        tabById.set(tabId, candidate)
      }
      wantedTabIds.delete(tabId)
    }
  }
  if (wantedTabIds.size > 0) {
    for (let index = 0; index < unifiedTabs.length; index += 1) {
      const tab = unifiedTabs[index]!
      if (!wantedTabIds.has(tab.id)) {
        continue
      }
      tabIndexes.set(tab.id, index)
      if (isStructuredAgentSessionTab(tab)) {
        tabById.set(tab.id, tab)
      }
      wantedTabIds.delete(tab.id)
      if (wantedTabIds.size === 0) {
        break
      }
    }
  }
  if (tabById.size === 0) {
    return { entries: [], needsOwnerInputs: false, tabIndexes }
  }
  const entries: ShownNativeChatSurfaceEntry[] = []
  const hasSplitGroups = groups.length > 1
  let needsOwnerInputs = false
  for (const group of groups) {
    if (!group.activeTabId) {
      continue
    }
    const tab = tabById.get(group.activeTabId)
    if (!tab) {
      continue
    }
    if (!tab.executionHostId) {
      needsOwnerInputs = true
    }
    const owner = structuredAgentSessionOwnerForTab(state, tab)
    if (!owner) {
      continue
    }
    entries.push({
      worktreeId,
      tab,
      groupId: group.id,
      owner,
      isActive: options.isActive,
      isFocusedGroup: options.isFocused && group.id === activeGroupId,
      preparingHandoff: options.preparingHandoff,
      hasSplitGroups,
      handoffId: options.handoffId
    })
  }
  return { entries, needsOwnerInputs, tabIndexes }
}

export const NativeChatSurfaceSlot = memo(function NativeChatSurfaceSlot({
  entry
}: {
  entry: ShownNativeChatSurfaceEntry
}): React.JSX.Element | null {
  const { tab, groupId, owner, worktreeId, isActive, isFocusedGroup, preparingHandoff } = entry
  const focusGroup = appStoreActions.focusGroup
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
  const takeChatPaneFlash = useCallback(
    (pane: HTMLElement) => takePendingChatPaneFlash(tab.id, pane),
    [tab.id]
  )
  if (!target) {
    return null
  }
  return (
    <RetainedPaneHost
      worktreeId={worktreeId}
      groupId={groupId}
      isVisible={isActive}
      unfocusedSplitGroup={entry.hasSplitGroups && !isFocusedGroup}
      data-structured-agent-session-overlay-tab-id={tab.id}
      onFocusOwningGroup={focusOwningGroup}
      onShown={takeChatPaneFlash}
    >
      <PaneCard>
        <NativeChatViewTabContext value={viewTab}>
          <NativeChatPaneLifetime
            isVisible={effectsConnected}
            shown={isActive}
            conversationKey={conversationKey}
          >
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
      </PaneCard>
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

function sameEntries(
  a: readonly ShownNativeChatSurfaceEntry[],
  b: readonly ShownNativeChatSurfaceEntry[]
): boolean {
  return a.length === b.length && a.every((entry, index) => sameEntry(entry, b[index]!))
}

const EMPTY_ENTRIES: readonly ShownNativeChatSurfaceEntry[] = []

type ShownWorktreeInputs = {
  worktreeId: string
  tabs: readonly Tab[]
  groups: readonly TabGroup[]
  activeGroupId: string | undefined
  isActive: boolean
  isFocused: boolean
  preparingHandoff: boolean
  handoffId: string | null
}

function sameWorktreeInputs(a: ShownWorktreeInputs, b: ShownWorktreeInputs): boolean {
  return (
    a.worktreeId === b.worktreeId &&
    a.tabs === b.tabs &&
    a.groups === b.groups &&
    a.activeGroupId === b.activeGroupId &&
    a.isActive === b.isActive &&
    a.isFocused === b.isFocused &&
    a.preparingHandoff === b.preparingHandoff &&
    a.handoffId === b.handoffId
  )
}

/**
 * Memoized store selector for visible structured chat surfaces.
 * Short-circuits on keyed slice references with zero tab traversal on unrelated store writes,
 * and checks all legacy workspace-owner inputs whenever any shown tab lacks an executionHostId.
 * Grid view shows several workspaces; only the active one's focused group counts as focused.
 */
export function createNativeChatSurfaceEntriesSelector(): (
  state: ReturnType<typeof useAppStore.getState>,
  activeWorktreeId: string | null,
  isTerminalViewActive: boolean,
  shownWorktreeIds?: ReadonlySet<string> | null
) => readonly ShownNativeChatSurfaceEntry[] {
  let cached: {
    inputs: ShownWorktreeInputs[]
    tabIndexesByWorktree: Map<string, Map<string, number>>
    needsOwnerInputs: boolean
    ownerInputs: WorktreeRuntimeOwnerState | null
    entries: readonly ShownNativeChatSurfaceEntry[]
  } | null = null

  const inputsFor = (
    state: ReturnType<typeof useAppStore.getState>,
    worktreeId: string,
    flags: Pick<ShownWorktreeInputs, 'isActive' | 'isFocused' | 'preparingHandoff' | 'handoffId'>
  ): ShownWorktreeInputs => ({
    worktreeId,
    tabs: state.unifiedTabsByWorktree[worktreeId] ?? EMPTY_UNIFIED_TABS,
    groups: state.groupsByWorktree[worktreeId] ?? EMPTY_GROUPS,
    activeGroupId: state.activeGroupIdByWorktree[worktreeId],
    ...flags
  })

  return (state, activeWorktreeId, isTerminalViewActive, shownWorktreeIds) => {
    if (!isTerminalViewActive) {
      cached = null
      return EMPTY_ENTRIES
    }
    const pendingId = state.activePendingCreationId ?? null
    const pending = pendingId ? state.pendingWorktreeCreations[pendingId] : undefined
    const handoffWorktreeId =
      pending?.chatInputHandedOff && pending.worktreeId ? pending.worktreeId : null
    const shownIds = shownWorktreeIds ?? (activeWorktreeId ? [activeWorktreeId] : [])
    const inputs: ShownWorktreeInputs[] = []
    for (const worktreeId of shownIds) {
      const isHandoff = handoffWorktreeId === worktreeId
      inputs.push(
        inputsFor(state, worktreeId, {
          isActive: true,
          isFocused: worktreeId === activeWorktreeId,
          preparingHandoff: isHandoff,
          handoffId: isHandoff ? pendingId : null
        })
      )
    }
    if (handoffWorktreeId && !inputs.some((input) => input.worktreeId === handoffWorktreeId)) {
      inputs.push(
        inputsFor(state, handoffWorktreeId, {
          isActive: false,
          isFocused: false,
          preparingHandoff: true,
          handoffId: pendingId
        })
      )
    }

    if (
      cached &&
      cached.inputs.length === inputs.length &&
      cached.inputs.every((input, index) => sameWorktreeInputs(input, inputs[index]!)) &&
      (!cached.needsOwnerInputs ||
        (cached.ownerInputs !== null &&
          sameStructuredAgentSessionOwnerInputs(cached.ownerInputs, state)))
    ) {
      return cached.entries
    }

    const nextEntries: ShownNativeChatSurfaceEntry[] = []
    let needsOwnerInputs = false
    const tabIndexesByWorktree = new Map<string, Map<string, number>>()
    for (const input of inputs) {
      const resolved = resolveShownEntries(
        state,
        input.worktreeId,
        input.tabs,
        input.groups,
        input.activeGroupId,
        input,
        cached?.tabIndexesByWorktree.get(input.worktreeId)
      )
      nextEntries.push(...resolved.entries)
      needsOwnerInputs ||= resolved.needsOwnerInputs
      tabIndexesByWorktree.set(input.worktreeId, resolved.tabIndexes)
    }

    const entries =
      cached && sameEntries(cached.entries, nextEntries) ? cached.entries : nextEntries
    cached = {
      inputs,
      tabIndexesByWorktree,
      needsOwnerInputs,
      ownerInputs: needsOwnerInputs ? snapshotStructuredAgentSessionOwnerInputs(state) : null,
      entries
    }
    return entries
  }
}

/**
 * Window-level owner of visible structured chat surfaces.
 * Keeps one mounted chat surface per visible chat pane slot and swaps props across switches
 * (including cross-workspace and bot-to-bot switches), while hidden chats render nothing.
 */
export const NativeChatSurfaceHost = memo(function NativeChatSurfaceHost({
  activeWorktreeId,
  shownWorktreeIds,
  isTerminalViewActive
}: {
  activeWorktreeId: string | null
  /** Every workspace on screen (grid view); null shows only the active one. */
  shownWorktreeIds: ReadonlySet<string> | null
  isTerminalViewActive: boolean
}): React.JSX.Element {
  const selectEntries = useMemo(() => createNativeChatSurfaceEntriesSelector(), [])
  const shownEntries = useAppStore((state) =>
    selectEntries(state, activeWorktreeId, isTerminalViewActive, shownWorktreeIds)
  )

  const [heldSlots, setHeldSlots] = useState<{
    entries: readonly ShownNativeChatSurfaceEntry[]
    slotState: NativeChatSurfaceSlotState
  }>(() => ({
    entries: shownEntries,
    slotState: assignNativeChatSurfaceSlots(EMPTY_NATIVE_CHAT_SURFACE_SLOT_STATE, shownEntries)
  }))
  const unchanged =
    heldSlots.entries === shownEntries || sameEntries(heldSlots.entries, shownEntries)
  let slotState = heldSlots.slotState
  if (!unchanged) {
    slotState = assignNativeChatSurfaceSlots(heldSlots.slotState, shownEntries)
    setHeldSlots({ entries: shownEntries, slotState })
  }

  return (
    <>
      {slotState.slots.map((slot) => (
        <NativeChatSurfaceSlot key={slot.slotId} entry={slot.entry} />
      ))}
    </>
  )
})
