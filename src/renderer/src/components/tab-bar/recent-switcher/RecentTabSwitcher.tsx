import React, { useCallback, useEffect, useRef, useState } from 'react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { useAppStore } from '../../../store/index'
import { activateCyclableTab } from '../../../lib/workspace/tabs/ipc-tab-switch'
import { getShortcutPlatform } from '../../../lib/keyboard/shortcut-platform'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import {
  activateFloatingWorkspaceCyclableTab,
  isFloatingWorkspacePanelFocused
} from '@/components/floating-terminal/workspace/floating-workspace-terminal-actions'
import {
  isRecentTabSwitcherCommitRelease,
  matchesRecentTabSwitcherChord
} from '../../../../../shared/keybindings/window-shortcut-policy'
import type { OtherWindowTabOverview } from '../../../../../shared/window-ownership/window-ownership-contracts'
import {
  focusWindowByKey,
  splitWindowsElsewhere,
  workspaceRefForRenderer
} from '@/lib/workspace/ownership/window-ownership-client'
import {
  buildRecentTabSwitcherModel,
  getNextRecentTabSwitcherIndex,
  normalizeCtrlTabOrderMode,
  type RecentTabSwitcherItem
} from './recent-tab-switching'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import { isModalBackdropShown } from '@/lib/overlay-interaction/visible-overlay'

const LazyRecentTabSwitcherOverlay = lazyWithRetry(
  () =>
    import('./RecentTabSwitcherOverlay').then((module) => ({
      default: module.RecentTabSwitcherOverlay
    })),
  { reloadKey: 'recent-tab-switcher-overlay' }
)

type SwitcherState = {
  items: RecentTabSwitcherItem[]
  selectedIndex: number
  targetWorktreeId: string
  otherWindowTabs: readonly OtherWindowTabOverview[]
}

function consumeKeyboardEvent(event: KeyboardEvent): void {
  event.preventDefault()
  event.stopPropagation()
}

export default function RecentTabSwitcher(): React.JSX.Element | null {
  const [switcher, setSwitcher] = useState<SwitcherState | null>(null)
  const switcherRef = useRef<SwitcherState | null>(null)
  const openGenerationRef = useRef(0)

  const setSwitcherState = useCallback((next: SwitcherState | null): void => {
    switcherRef.current = next
    setSwitcher(next)
  }, [])

  const openOrAdvance = useCallback(
    (direction: 1 | -1): void => {
      const store = useAppStore.getState()
      const current = switcherRef.current
      // Why: the chord stays claimed, but must not switch tabs hidden behind a modal.
      if (!current && isModalBackdropShown()) {
        return
      }
      const targetWorktreeId =
        current?.targetWorktreeId ??
        (isFloatingWorkspacePanelFocused() ? FLOATING_TERMINAL_WORKTREE_ID : store.activeWorktreeId)
      const isFloating = targetWorktreeId === FLOATING_TERMINAL_WORKTREE_ID
      if ((!isFloating && store.activeView !== 'terminal') || !targetWorktreeId) {
        return
      }

      const mode = normalizeCtrlTabOrderMode(store.settings?.ctrlTabOrderMode)
      const otherWindowTabs = current?.otherWindowTabs ?? []
      const model = buildRecentTabSwitcherModel(store, targetWorktreeId, mode, otherWindowTabs)
      const selectedKey = current?.items[current.selectedIndex]?.key ?? null
      if (model) {
        const currentIndex =
          selectedKey == null
            ? model.activeIndex
            : model.items.findIndex((item) => item.key === selectedKey)
        const selectedIndex = getNextRecentTabSwitcherIndex(
          model.items.length,
          currentIndex,
          direction
        )
        setSwitcherState({
          items: model.items,
          selectedIndex,
          targetWorktreeId,
          otherWindowTabs
        })
      }

      // First open on a split workspace: append tabs held by other windows once fetched.
      if (
        !current &&
        !isFloating &&
        splitWindowsElsewhere(targetWorktreeId, store.activeWorkspaceExecutionHostId).length > 0 &&
        typeof window !== 'undefined' &&
        typeof window.api?.ownership?.listOtherWindowTabs === 'function'
      ) {
        const generation = (openGenerationRef.current += 1)
        void window.api.ownership
          .listOtherWindowTabs()
          .then((entries) => {
            if (openGenerationRef.current !== generation) {
              return
            }
            const matching = entries.filter((entry) => entry.workspaceKey === targetWorktreeId)
            if (matching.length === 0) {
              return
            }
            const liveState = useAppStore.getState()
            const activeSwitcher = switcherRef.current
            if (activeSwitcher && activeSwitcher.targetWorktreeId !== targetWorktreeId) {
              return
            }
            const nextModel = buildRecentTabSwitcherModel(
              liveState,
              targetWorktreeId,
              normalizeCtrlTabOrderMode(liveState.settings?.ctrlTabOrderMode),
              matching
            )
            if (!nextModel) {
              return
            }
            const currentSelectedKey =
              activeSwitcher?.items[activeSwitcher.selectedIndex]?.key ?? null
            const nextIndex =
              currentSelectedKey != null
                ? Math.max(
                    0,
                    nextModel.items.findIndex((item) => item.key === currentSelectedKey)
                  )
                : getNextRecentTabSwitcherIndex(
                    nextModel.items.length,
                    nextModel.activeIndex,
                    direction
                  )
            setSwitcherState({
              items: nextModel.items,
              selectedIndex: nextIndex,
              targetWorktreeId,
              otherWindowTabs: matching
            })
          })
          .catch(() => {})
      }
    },
    [setSwitcherState]
  )

  const commit = useCallback((): void => {
    openGenerationRef.current += 1
    const current = switcherRef.current
    setSwitcherState(null)
    const selected = current?.items[current.selectedIndex]
    if (!selected) {
      return
    }
    const store = useAppStore.getState()
    if (selected.ownerWindowKey) {
      const ref = workspaceRefForRenderer(
        current.targetWorktreeId,
        store.activeWorkspaceExecutionHostId
      )
      const select = typeof window !== 'undefined' ? window.api?.ownership?.select : undefined
      if (select) {
        void select(ref, { focus: true, ...(selected.tabId ? { tabId: selected.tabId } : {}) })
      } else {
        void focusWindowByKey(selected.ownerWindowKey)
      }
      return
    }
    if (current.targetWorktreeId === FLOATING_TERMINAL_WORKTREE_ID) {
      activateFloatingWorkspaceCyclableTab(store, selected)
    } else {
      activateCyclableTab(store, selected)
    }
  }, [setSwitcherState])

  const cancel = useCallback((): void => {
    openGenerationRef.current += 1
    setSwitcherState(null)
  }, [setSwitcherState])

  useEffect(() => {
    const unsubscribeKeyDown = window.api.ui.onCtrlTabKeyDown(({ shiftKey }) => {
      openOrAdvance(shiftKey ? -1 : 1)
    })
    const unsubscribeKeyUp = window.api.ui.onCtrlTabKeyUp(commit)
    return () => {
      unsubscribeKeyDown()
      unsubscribeKeyUp()
    }
  }, [commit, openOrAdvance])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const store = useAppStore.getState()
      if (matchesRecentTabSwitcherChord(event, getShortcutPlatform(), store.keybindings)) {
        // Respect configured bindings for renderer-dispatched keys that bypass Electron’s native input path.
        consumeKeyboardEvent(event)
        openOrAdvance(event.shiftKey ? -1 : 1)
        return
      }
      if (!switcherRef.current) {
        return
      }
      if (event.key === 'Escape') {
        consumeKeyboardEvent(event)
        cancel()
      }
    }
    const onKeyUp = (event: KeyboardEvent): void => {
      if (!switcherRef.current || !isRecentTabSwitcherCommitRelease(event)) {
        return
      }
      consumeKeyboardEvent(event)
      commit()
    }
    addAppKeyListener('keydown', onKeyDown)
    addAppKeyListener('keyup', onKeyUp)
    window.addEventListener('blur', cancel)
    return () => {
      removeAppKeyListener('keydown', onKeyDown)
      removeAppKeyListener('keyup', onKeyUp)
      window.removeEventListener('blur', cancel)
    }
  }, [cancel, commit, openOrAdvance])

  if (!switcher) {
    return null
  }

  return (
    <React.Suspense fallback={null}>
      <LazyRecentTabSwitcherOverlay items={switcher.items} selectedIndex={switcher.selectedIndex} />
    </React.Suspense>
  )
}
