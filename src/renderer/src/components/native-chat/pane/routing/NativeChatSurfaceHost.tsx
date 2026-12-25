import { Activity, memo, Suspense, useCallback, useMemo, useState } from 'react'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { useAppStore } from '@/store'
import { structuredAgentSessionTargetForHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { ActivityPortalContainer } from '@/components/ui/activity-portal-container'
import { takePendingChatPaneFlash } from '@/components/terminal-pane/input/focus/focused-pane-rim-flash'
import { RetainedPaneHost } from '../../../tab-group/retained-pane/RetainedPaneHost'
import { PaneCard } from '../../../tab-group/panel/PaneCard'
import { NativeChatComposerEditorOwner } from '../../composer/editor/native-chat-composer-editor-owner'
import { NativeChatHostOutageOwner } from '../../host-access/native-chat-host-outage-owner'
import { NativeChatPaneLifetime } from '../ownership/native-chat-pane-lifetime'
import { NativeChatViewTabContext } from '../ownership/native-chat-view-memory'
import {
  assignNativeChatSurfaceSlots,
  EMPTY_NATIVE_CHAT_SURFACE_SLOT_STATE,
  type NativeChatSurfaceSlotState,
  type ShownNativeChatSurfaceEntry
} from './native-chat-surface-slots'
import { appStoreActions } from '@/store/actions'
import { parseExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { botTileAnchorId } from './BotTileChatAnchor'
import type { NativeChatTileTarget } from './native-chat-tile-targets'
import { createNativeChatSurfaceEntriesSelector, sameEntries } from './native-chat-surface-entries'
export { createNativeChatSurfaceEntriesSelector } from './native-chat-surface-entries'

const NativeChatView = lazy(() => import('../../NativeChatView'))

export const NativeChatSurfaceSlot = memo(function NativeChatSurfaceSlot({
  entry,
  onTileFocus
}: {
  entry: ShownNativeChatSurfaceEntry
  onTileFocus?: (paneId: string) => void
}): React.JSX.Element | null {
  const { tab, groupId, owner, worktreeId, isActive, isFocusedGroup, preparingHandoff } = entry
  const focusGroup = appStoreActions.focusGroup
  const focusOwningGroup = useCallback(
    (targetGroupId: string) => {
      if (entry.tilePaneId) {
        const host = parseExecutionHostId(owner)
        if (host && onTileFocus && appStoreActions.setActiveWorktree(worktreeId, host.id)) {
          appStoreActions.activateTab(tab.id, { worktreeId, recordFocus: false })
          onTileFocus(entry.tilePaneId)
        }
      } else {
        focusGroup(worktreeId, targetGroupId)
      }
    },
    [entry.tilePaneId, focusGroup, onTileFocus, owner, tab.id, worktreeId]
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
      anchorGroupId={entry.tilePaneId ? botTileAnchorId(entry.tilePaneId) : groupId}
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

export const NativeChatSurfaceHost = memo(function NativeChatSurfaceHost({
  activeWorktreeId,
  isTerminalViewActive,
  tileTargets,
  focusedPaneId,
  onTileFocus
}: {
  activeWorktreeId: string | null
  isTerminalViewActive: boolean
  tileTargets?: readonly NativeChatTileTarget[]
  focusedPaneId?: string | null
  onTileFocus?: (paneId: string) => void
}): React.JSX.Element {
  const selectEntries = useMemo(() => createNativeChatSurfaceEntriesSelector(), [])
  const shownEntries = useAppStore((state) =>
    selectEntries(state, activeWorktreeId, isTerminalViewActive, tileTargets, focusedPaneId)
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
        <NativeChatSurfaceSlot key={slot.slotId} entry={slot.entry} onTileFocus={onTileFocus} />
      ))}
    </>
  )
})
