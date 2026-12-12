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
import type { WindowWorkspaceRef } from '../../../../../shared/window-ownership/window-claims'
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
  targetRef: WindowWorkspaceRef | null
  otherWindowTabs: readonly OtherWindowTabOverview[]
}

type PendingLookup = {
  generation: number
  targetWorktreeId: string
  targetRef: WindowWorkspaceRef
  directions: (1 | -1)[]
  released: boolean
}

function sameWorkspaceRef(a: WindowWorkspaceRef, b: WindowWorkspaceRef): boolean {
  return a.hostId === b.hostId && a.workspaceKey === b.workspaceKey
}

function commitSwitcherItem(
  selected: RecentTabSwitcherItem,
  targetWorktreeId: string,
  targetRef: WindowWorkspaceRef | null
): void {
  if (selected.ownerWindowKey) {
    const ref =
      selected.ownerHostId && selected.ownerWorkspaceKey
        ? { hostId: selected.ownerHostId, workspaceKey: selected.ownerWorkspaceKey }
        : targetRef
    const select = typeof window !== 'undefined' ? window.api?.ownership?.select : undefined
    if (select && ref) {
      void select(ref, { focus: true, ...(selected.tabId ? { tabId: selected.tabId } : {}) })
    } else {
      void focusWindowByKey(selected.ownerWindowKey)
    }
    return
  }
  const store = useAppStore.getState()
  if (targetWorktreeId === FLOATING_TERMINAL_WORKTREE_ID) {
    activateFloatingWorkspaceCyclableTab(store, selected)
  } else {
    activateCyclableTab(store, selected)
  }
}

function consumeKeyboardEvent(event: KeyboardEvent): void {
  event.preventDefault()
  event.stopPropagation()
}

export default function RecentTabSwitcher(): React.JSX.Element | null {
  const [switcher, setSwitcher] = useState<SwitcherState | null>(null)
  const switcherRef = useRef<SwitcherState | null>(null)
  const pendingRef = useRef<PendingLookup | null>(null)
  const openGenerationRef = useRef(0)

  const setSwitcherState = useCallback((next: SwitcherState | null): void => {
    switcherRef.current = next
    setSwitcher(next)
  }, [])

  const openOrAdvance = useCallback(
    (direction: 1 | -1): void => {
      const current = switcherRef.current
      if (!current && pendingRef.current) {
        if (!pendingRef.current.released) {
          pendingRef.current.directions.push(direction)
          return
        }
        // A new Ctrl+Tab supersedes a released pending lookup before its reply arrives.
        openGenerationRef.current += 1
        pendingRef.current = null
      }
      // Why: the chord stays claimed, but must not switch tabs hidden behind a modal.
      if (!current && isModalBackdropShown()) {
        return
      }
      const store = useAppStore.getState()
      const targetWorktreeId =
        current?.targetWorktreeId ??
        (isFloatingWorkspacePanelFocused() ? FLOATING_TERMINAL_WORKTREE_ID : store.activeWorktreeId)
      const isFloating = targetWorktreeId === FLOATING_TERMINAL_WORKTREE_ID
      if ((!isFloating && store.activeView !== 'terminal') || !targetWorktreeId) {
        return
      }
      const targetRef = current
        ? current.targetRef
        : isFloating
          ? null
          : workspaceRefForRenderer(targetWorktreeId, store.activeWorkspaceExecutionHostId)

      const mode = normalizeCtrlTabOrderMode(store.settings?.ctrlTabOrderMode)
      const otherWindowTabs = current?.otherWindowTabs ?? []
      const model = buildRecentTabSwitcherModel(
        store,
        targetWorktreeId,
        mode,
        otherWindowTabs,
        targetRef?.hostId
      )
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
          targetRef,
          otherWindowTabs
        })
      }

      // First open on a split workspace: append tabs held by other windows once fetched.
      if (
        !current &&
        !isFloating &&
        targetRef &&
        splitWindowsElsewhere(targetRef.workspaceKey, targetRef.hostId).length > 0 &&
        typeof window !== 'undefined' &&
        typeof window.api?.ownership?.listOtherWindowTabs === 'function'
      ) {
        const generation = (openGenerationRef.current += 1)
        if (!model) {
          pendingRef.current = {
            generation,
            targetWorktreeId,
            targetRef,
            directions: [direction],
            released: false
          }
        }
        void window.api.ownership
          .listOtherWindowTabs()
          .then((entries) => {
            if (openGenerationRef.current !== generation) {
              if (pendingRef.current?.generation === generation) {
                pendingRef.current = null
              }
              return
            }
            const pending =
              pendingRef.current?.generation === generation ? pendingRef.current : null
            if (pending) {
              pendingRef.current = null
            }
            const matching = entries.filter(
              (entry) =>
                entry.hostId === targetRef.hostId && entry.workspaceKey === targetRef.workspaceKey
            )
            if (matching.length === 0) {
              return
            }
            const liveState = useAppStore.getState()
            const activeSwitcher = switcherRef.current
            if (activeSwitcher) {
              if (
                !activeSwitcher.targetRef ||
                !sameWorkspaceRef(activeSwitcher.targetRef, targetRef)
              ) {
                return
              }
            } else {
              if (liveState.activeView !== 'terminal' || !liveState.activeWorktreeId) {
                return
              }
              const liveRef = workspaceRefForRenderer(
                liveState.activeWorktreeId,
                liveState.activeWorkspaceExecutionHostId
              )
              if (!sameWorkspaceRef(liveRef, targetRef)) {
                return
              }
            }
            const nextModel = buildRecentTabSwitcherModel(
              liveState,
              targetWorktreeId,
              normalizeCtrlTabOrderMode(liveState.settings?.ctrlTabOrderMode),
              matching,
              targetRef.hostId
            )
            if (!nextModel) {
              return
            }
            const currentSelectedKey =
              activeSwitcher?.items[activeSwitcher.selectedIndex]?.key ?? null
            let nextIndex: number
            if (currentSelectedKey != null) {
              nextIndex = Math.max(
                0,
                nextModel.items.findIndex((item) => item.key === currentSelectedKey)
              )
            } else {
              nextIndex = nextModel.activeIndex
              for (const step of pending?.directions ?? [direction]) {
                nextIndex = getNextRecentTabSwitcherIndex(nextModel.items.length, nextIndex, step)
              }
            }
            if (pending?.released) {
              openGenerationRef.current += 1
              const selected = nextModel.items[nextIndex]
              if (selected) {
                commitSwitcherItem(selected, targetWorktreeId, targetRef)
              }
              return
            }
            setSwitcherState({
              items: nextModel.items,
              selectedIndex: nextIndex,
              targetWorktreeId,
              targetRef,
              otherWindowTabs: matching
            })
          })
          .catch(() => {
            if (pendingRef.current?.generation === generation) {
              pendingRef.current = null
            }
          })
      }
    },
    [setSwitcherState]
  )

  const commit = useCallback((): void => {
    const current = switcherRef.current
    if (current) {
      openGenerationRef.current += 1
      pendingRef.current = null
      setSwitcherState(null)
      const selected = current.items[current.selectedIndex]
      if (selected) {
        commitSwitcherItem(selected, current.targetWorktreeId, current.targetRef)
      }
      return
    }
    if (pendingRef.current) {
      pendingRef.current.released = true
    }
  }, [setSwitcherState])

  const cancel = useCallback((): void => {
    openGenerationRef.current += 1
    pendingRef.current = null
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
      if (!switcherRef.current && !pendingRef.current) {
        return
      }
      if (event.key === 'Escape') {
        consumeKeyboardEvent(event)
        cancel()
      }
    }
    const onKeyUp = (event: KeyboardEvent): void => {
      const awaitingRelease = Boolean(
        switcherRef.current || (pendingRef.current && !pendingRef.current.released)
      )
      if (!awaitingRelease || !isRecentTabSwitcherCommitRelease(event)) {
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
