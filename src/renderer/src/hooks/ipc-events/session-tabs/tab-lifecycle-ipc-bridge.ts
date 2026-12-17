import { dispatchWorkspaceTabCommand } from '@/lib/workspace/tabs/workspace-tab-commands'
import { computeBrowserSplitFocusEligibilityByWorkspace } from '@/lib/workspace/tabs/tab-group-focus'
import { replayAppKeyDown } from '@/lib/keyboard/app-keyboard-router'
import { activateTabNumberShortcut } from '@/lib/keyboard/tab-number-shortcuts'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import type { BrowserSplitFocusEligibility } from '../../../../../shared/browser/guest-lifecycle/browser-page-command-target'
import { isModalBackdropShown } from '@/lib/overlay-interaction/visible-overlay'
import { useAppStore } from '@/store/index'

function splitFocusEligibilityMapsEqual(
  a: Record<string, BrowserSplitFocusEligibility> | null,
  b: Record<string, BrowserSplitFocusEligibility>
): boolean {
  if (!a) {
    return false
  }
  const aKeys = Object.keys(a)
  const bKeys = Object.keys(b)
  if (aKeys.length !== bKeys.length) {
    return false
  }
  for (const key of bKeys) {
    const prev = a[key]
    const next = b[key]
    if (
      !prev ||
      prev.hasHorizontalSplit !== next.hasHorizontalSplit ||
      prev.canFocusLeft !== next.canFocusLeft ||
      prev.canFocusRight !== next.canFocusRight
    ) {
      return false
    }
  }
  return true
}

export function switchRecentTabFromShortcut(): void {
  if (isModalBackdropShown()) {
    return
  }
  dispatchWorkspaceTabCommand({ type: 'previous-recent' })
}

export function registerTabLifecycleIpcBridge(unsubs: (() => void)[]): void {
  let lastReportedSplitFocus: Record<string, BrowserSplitFocusEligibility> | null = null
  const publishSplitFocusEligibility = (state: ReturnType<typeof useAppStore.getState>): void => {
    const report = window.api?.browser?.reportSplitFocusEligibility
    if (!report) {
      return
    }
    const next = computeBrowserSplitFocusEligibilityByWorkspace(state)
    if (splitFocusEligibilityMapsEqual(lastReportedSplitFocus, next)) {
      return
    }
    lastReportedSplitFocus = next
    report(next)
  }
  publishSplitFocusEligibility(useAppStore.getState())
  unsubs.push(
    useAppStore.subscribe((state, prevState) => {
      if (
        state.layoutByWorktree === prevState.layoutByWorktree &&
        state.groupsByWorktree === prevState.groupsByWorktree &&
        state.unifiedTabsByWorktree === prevState.unifiedTabsByWorktree
      ) {
        return
      }
      publishSplitFocusEligibility(state)
    })
  )
  unsubs.push(
    // Why: a focused page is its own process, so main hands its tab chords back to run through
    // the same app shortcut owners a key pressed in Orca's own UI reaches.
    window.api.ui.onBrowserPageTabShortcut((input) =>
      replayAppKeyDown(
        Object.assign(
          new KeyboardEvent('keydown', {
            key: input.key,
            code: input.code,
            altKey: input.alt,
            metaKey: input.meta,
            ctrlKey: input.control,
            shiftKey: input.shift,
            cancelable: true
          }),
          // Why: keybinding matching reads doubleTapModifier, and split-group focus reads sourceBrowserPageId.
          {
            doubleTapModifier: input.doubleTapModifier,
            sourceBrowserPageId: input.sourceBrowserPageId
          }
        )
      )
    )
  )
  unsubs.push(
    window.api.ui.onCloseActiveTab((payload) => {
      // Why: main already consumed the guest's key, so drop it while a modal covers the tabs.
      if (isModalBackdropShown()) {
        return
      }
      dispatchWorkspaceTabCommand({
        type: 'close',
        ...(payload?.sourceId
          ? { target: { kind: 'browser-source', sourceId: payload.sourceId } as const }
          : {})
      })
    })
  )

  unsubs.push(
    window.api.ui.onSelectFloatingIndex(({ index }) => {
      activateTabNumberShortcut(index, FLOATING_TERMINAL_WORKTREE_ID)
    })
  )

  unsubs.push(window.api.ui.onSwitchRecentTab(switchRecentTabFromShortcut))
}
