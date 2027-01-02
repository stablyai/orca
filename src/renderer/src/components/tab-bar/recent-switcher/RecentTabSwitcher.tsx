import React, { useCallback, useEffect, useRef, useState } from 'react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { useAppStore } from '../../../store/index'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { activateCyclableTab } from '../../../lib/workspace/tabs/ipc-tab-switch'
import { getShortcutPlatform } from '../../../lib/keyboard/shortcut-platform'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'
import {
  activateFloatingWorkspaceCyclableTab,
  isFloatingWorkspacePanelFocused
} from '@/store/workspaces/floating/floating-workspace-terminal-actions'
import {
  isRecentTabSwitcherCommitRelease,
  matchesRecentTabSwitcherChord
} from '#shared/keybindings/window-shortcut-policy'
import type { WindowWorkspaceRef } from '#shared/window-ownership/window-claims'
import type { OtherWindowTabOverview } from '#shared/window-ownership/window-ownership-contracts'
import {
  focusWindowByKey,
  isCurrentTabWindowWorkspace,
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
import { blocksWorkspaceTabShortcut } from '@/lib/keyboard/workspace-tab-shortcut-focus'
import { getKeybindingContext } from '@/components/terminal/workbench/terminal-workspace-model'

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
  /** The pick passed an end of the local list, so other windows' tabs can change it. */
  wrapped: boolean
  fallbackItem?: RecentTabSwitcherItem
}

function sameWorkspaceRef(a: WindowWorkspaceRef, b: WindowWorkspaceRef): boolean {
  return a.hostId === b.hostId && a.workspaceKey === b.workspaceKey
}

function isLiveWorkspaceRef(targetRef: WindowWorkspaceRef): boolean {
  const liveState = useAppStore.getState()
  if (liveState.activeView !== 'terminal' || !liveState.activeWorktreeId) {
    return false
  }
  const liveRef = workspaceRefForRenderer(
    liveState.activeWorktreeId,
    liveState.activeWorkspaceExecutionHostId
  )
  return sameWorkspaceRef(liveRef, targetRef)
}

function commitSwitcherItem(
  selected: RecentTabSwitcherItem,
  targetWorktreeId: string,
  targetRef: WindowWorkspaceRef | null
): void {
  // A different control can take focus while other windows report their tabs.
  if (blocksWorkspaceTabShortcut()) {
    return
  }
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

function commitFallback(pending: PendingLookup | null): void {
  if (pending?.released && pending.fallbackItem && isLiveWorkspaceRef(pending.targetRef)) {
    commitSwitcherItem(pending.fallbackItem, pending.targetWorktreeId, pending.targetRef)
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

  // The user's next input ends a released lookup, so a late reply can't move them afterwards.
  const settleReleasedLookup = useCallback((): void => {
    const pending = pendingRef.current
    if (pending?.released) {
      openGenerationRef.current += 1
      pendingRef.current = null
      if (!isModalBackdropShown()) {
        commitFallback(pending)
      }
    }
  }, [])

  const cancel = useCallback((): void => {
    openGenerationRef.current += 1
    pendingRef.current = null
    setSwitcherState(null)
  }, [setSwitcherState])

  const openOrAdvance = useCallback(
    (direction: 1 | -1, target?: EventTarget | null): void => {
      // Why: the chord stays claimed, but must not switch tabs hidden behind a modal.
      if (isModalBackdropShown()) {
        cancel()
        return
      }
      if (blocksWorkspaceTabShortcut(target)) {
        return
      }
      const current = switcherRef.current
      settleReleasedLookup()
      if (pendingRef.current) {
        pendingRef.current.directions.push(direction)
        if (!current) {
          return
        }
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
      let wrapped = false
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
        wrapped = selectedIndex !== currentIndex + direction
        if (pendingRef.current && wrapped) {
          pendingRef.current.wrapped = true
        }
        setSwitcherState({
          items: model.items,
          selectedIndex,
          targetWorktreeId,
          targetRef,
          otherWindowTabs
        })
      }

      // First open on a split workspace or from a tab window (its owner isn't in the split list): append other windows' tabs.
      if (
        !current &&
        !isFloating &&
        targetRef &&
        (isCurrentTabWindowWorkspace(targetRef.workspaceKey, targetRef.hostId) ||
          splitWindowsElsewhere(targetRef.workspaceKey, targetRef.hostId).length > 0) &&
        typeof window !== 'undefined' &&
        typeof window.api?.ownership?.listOtherWindowTabs === 'function'
      ) {
        const generation = (openGenerationRef.current += 1)
        pendingRef.current = {
          generation,
          targetWorktreeId,
          targetRef,
          directions: [direction],
          released: false,
          wrapped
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
            if (isModalBackdropShown()) {
              cancel()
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
              commitFallback(pending)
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
            } else if (!isLiveWorkspaceRef(targetRef)) {
              return
            }
            const nextModel = buildRecentTabSwitcherModel(
              liveState,
              targetWorktreeId,
              normalizeCtrlTabOrderMode(liveState.settings?.ctrlTabOrderMode),
              matching,
              targetRef.hostId
            )
            if (!nextModel) {
              commitFallback(pending)
              return
            }
            let nextIndex = nextModel.activeIndex
            for (const step of pending?.directions ?? [direction]) {
              nextIndex = getNextRecentTabSwitcherIndex(nextModel.items.length, nextIndex, step)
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
              const pending = pendingRef.current
              pendingRef.current = null
              if (openGenerationRef.current !== generation) {
                return
              }
              if (isModalBackdropShown()) {
                cancel()
                return
              }
              commitFallback(pending)
            }
          })
      }
    },
    [cancel, setSwitcherState, settleReleasedLookup]
  )

  const commit = useCallback((): void => {
    if (isModalBackdropShown()) {
      cancel()
      return
    }
    const current = switcherRef.current
    const pending = pendingRef.current
    if (pending && (pending.wrapped || !current)) {
      if (!pending.released) {
        pending.released = true
        if (current) {
          pending.fallbackItem = current.items[current.selectedIndex]
          setSwitcherState(null)
        }
      }
      return
    }
    if (current) {
      openGenerationRef.current += 1
      pendingRef.current = null
      setSwitcherState(null)
      const selected = current.items[current.selectedIndex]
      if (selected && (!current.targetRef || isLiveWorkspaceRef(current.targetRef))) {
        commitSwitcherItem(selected, current.targetWorktreeId, current.targetRef)
      }
    }
  }, [cancel, setSwitcherState])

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
      if (
        event.code === 'Tab' &&
        matchesRecentTabSwitcherChord(event, getShortcutPlatform(), store.keybindings, {
          context: getKeybindingContext(event.target),
          terminalShortcutPolicy: store.settings?.terminalShortcutPolicy
        })
      ) {
        // Respect configured bindings for renderer-dispatched keys that bypass Electron’s native input path.
        consumeKeyboardEvent(event)
        openOrAdvance(event.shiftKey ? -1 : 1, event.target)
        return
      }
      if (!switcherRef.current && !pendingRef.current) {
        return
      }
      if (event.key === 'Escape') {
        consumeKeyboardEvent(event)
        cancel()
      } else if (!event.repeat) {
        settleReleasedLookup()
        // A saved shortcut owns this chord, so releasing Ctrl must not switch again.
        if (event.code === 'Tab' && event.ctrlKey && event.shiftKey) {
          cancel()
        }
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
    const onPointerDown = (): void => {
      if (pendingRef.current?.released) {
        settleReleasedLookup()
      } else if (switcherRef.current || pendingRef.current) {
        cancel()
      }
    }
    const unsubscribeWorkspace = subscribeAppStoreKeys(
      ['activeView', 'activeWorktreeId', 'activeWorkspaceExecutionHostId'],
      () => {
        const targetRef = switcherRef.current?.targetRef ?? pendingRef.current?.targetRef
        if (targetRef && !isLiveWorkspaceRef(targetRef)) {
          cancel()
        }
      }
    )
    addAppKeyListener('keydown', onKeyDown)
    addAppKeyListener('keyup', onKeyUp)
    window.addEventListener('pointerdown', onPointerDown, { capture: true })
    window.addEventListener('blur', cancel)
    return () => {
      unsubscribeWorkspace()
      removeAppKeyListener('keydown', onKeyDown)
      removeAppKeyListener('keyup', onKeyUp)
      window.removeEventListener('pointerdown', onPointerDown, { capture: true })
      window.removeEventListener('blur', cancel)
    }
  }, [cancel, commit, openOrAdvance, settleReleasedLookup])

  if (!switcher) {
    return null
  }

  return (
    <React.Suspense fallback={null}>
      <LazyRecentTabSwitcherOverlay items={switcher.items} selectedIndex={switcher.selectedIndex} />
    </React.Suspense>
  )
}
