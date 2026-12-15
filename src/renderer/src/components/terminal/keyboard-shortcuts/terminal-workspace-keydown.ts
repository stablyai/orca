import { reopenClosedWorkspaceTab } from '../tab-lifecycle/reopen-closed-workspace-tab'
import { dispatchWorkspaceTabCommand } from '@/lib/workspace/tabs/workspace-tab-commands'
import { keybindingMatchesAction } from '../../../../../shared/keybindings/matching'
import type { KeybindingActionId } from '../../../../../shared/keybindings/types'
import { matchesRecentTabSwitcherChord } from '../../../../../shared/keybindings/window-shortcut-policy'
import { useAppStore } from '../../../store/index'
import {
  handleEmptyFloatingWorkspacePanelCloseShortcut,
  isFloatingWorkspaceKeyTarget
} from '@/components/floating-terminal/workspace/floating-workspace-terminal-actions'
import { floatingTerminalCreateActions } from '@/components/floating-terminal/workspace/use-floating-terminal-create-actions'
import { showTerminalShortcutCaptureNotification } from '@/lib/notifications/terminal-shortcut-capture-notification'
import {
  ensureClientCreationActionAllowed,
  showClientCreationActionError
} from '@/lib/workspace/creation/surface-policy/client-creation-action-error'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import { getKeybindingContext } from '../workbench/terminal-workspace-model'
import { isAgentTerminalPreviewTarget } from '../../dashboard/terminal-preview/agent-terminal-preview-target'
import { isModalBackdropShown } from '@/lib/overlay-interaction/visible-overlay'
import { resolveTerminalAgentTabShortcut } from './terminal-agent-tab-shortcut'
import { getDetectionTargetIdentityForWorktree } from '@/lib/agent-session/launch/inventory/agent-detection-target-inventory'
import {
  launchAgentTabShortcut,
  launchFloatingWorkspaceAgentShortcut
} from './agent-tab-shortcut-launch'
import { handleTerminalWorkspaceEditorShortcut } from './terminal-workspace-editor-shortcuts'
import type { TerminalActivationController } from '../tab-lifecycle/use-terminal-activation-actions'

export function handleTerminalWorkspaceKeyDown(
  event: KeyboardEvent,
  controller: TerminalActivationController,
  shortcutPlatform: NodeJS.Platform
): void {
  const {
    activeWorktreeId,
    handleCloseAllFiles,
    handleNewBrowserTab,
    handleNewBrowserTabSplitRight,
    handleNewFile,
    handleNewSimulatorTab,
    handleNewTab,
    keybindings,
    mobileEmulatorEnabled,
    terminalShortcutPolicy
  } = controller
  // Let the focused Settings recorder capture shortcuts without executing them.
  if (event.target instanceof Element && event.target.closest('[data-shortcut-recorder-active]')) {
    return
  }
  const context = getKeybindingContext(event.target)
  const floatingWorkspaceFocused = isFloatingWorkspaceKeyTarget(event.target)
  const matchShortcut = (actionId: KeybindingActionId): boolean =>
    keybindingMatchesAction(actionId, event, shortcutPlatform, keybindings, {
      context,
      terminalShortcutPolicy
    })
  // Why: tab commands would act on tabs hidden behind a modal, which owns the keyboard. Read the DOM
  // once and only after a tab chord matched, so ordinary keystrokes pay nothing.
  let modalCoversWorkspace: boolean | undefined
  const matchTabShortcut = (actionId: KeybindingActionId): boolean =>
    matchShortcut(actionId) && !(modalCoversWorkspace ??= isModalBackdropShown())
  const notifyTerminalCapture = (actionId: KeybindingActionId): void => {
    if (context !== 'terminal' || terminalShortcutPolicy !== 'orca-first') {
      return
    }
    showTerminalShortcutCaptureNotification({
      actionId,
      platform: shortcutPlatform,
      keybindings
    })
  }
  if (activeWorktreeId && !event.repeat) {
    const agentShortcut = resolveTerminalAgentTabShortcut({
      activeWorktreeId: floatingWorkspaceFocused ? FLOATING_TERMINAL_WORKTREE_ID : activeWorktreeId,
      keybindings,
      matchShortcut: matchTabShortcut,
      includeTerminal: true
    })
    if (agentShortcut.actionId) {
      event.preventDefault()
      notifyTerminalCapture(agentShortcut.actionId)
      if (agentShortcut.actionId === 'tab.newTerminal') {
        if (floatingWorkspaceFocused) {
          floatingTerminalCreateActions.createFloatingTerminalTab()
        } else {
          handleNewTab()
        }
        return
      }
      if (floatingWorkspaceFocused) {
        // Why: this capture listener usually runs before the floating panel's own, so it routes there too.
        launchFloatingWorkspaceAgentShortcut(agentShortcut)
        return
      }
      const detectionTarget = getDetectionTargetIdentityForWorktree(
        useAppStore.getState(),
        activeWorktreeId
      )
      launchAgentTabShortcut(activeWorktreeId, agentShortcut, () => {
        const latest = useAppStore.getState()
        return (
          latest.activeWorktreeId === activeWorktreeId &&
          getDetectionTargetIdentityForWorktree(latest, activeWorktreeId) === detectionTarget
        )
      })
      return
    }
  }

  if (!event.repeat && matchTabShortcut('tab.reopenClosed')) {
    event.preventDefault()
    notifyTerminalCapture('tab.reopenClosed')
    try {
      reopenClosedWorkspaceTab(
        floatingWorkspaceFocused ? FLOATING_TERMINAL_WORKTREE_ID : activeWorktreeId
      )
    } catch (error) {
      showClientCreationActionError(error)
    }
    return
  }
  if (!activeWorktreeId) {
    return
  }
  if (!event.repeat && matchTabShortcut('tab.newBrowser')) {
    event.preventDefault()
    notifyTerminalCapture('tab.newBrowser')
    const browserWorkspaceId = floatingWorkspaceFocused
      ? FLOATING_TERMINAL_WORKTREE_ID
      : activeWorktreeId
    if (!ensureClientCreationActionAllowed(browserWorkspaceId, 'managed-browser')) {
      return
    }
    if (floatingWorkspaceFocused) {
      floatingTerminalCreateActions.createFloatingBrowserTab()
      return
    }
    handleNewBrowserTab()
    return
  }
  if (!event.repeat && matchTabShortcut('tab.newBrowserSplitRight')) {
    event.preventDefault()
    notifyTerminalCapture('tab.newBrowserSplitRight')
    if (
      !floatingWorkspaceFocused &&
      ensureClientCreationActionAllowed(activeWorktreeId, 'managed-browser')
    ) {
      handleNewBrowserTabSplitRight()
    }
    return
  }
  if (!event.repeat && mobileEmulatorEnabled && matchTabShortcut('tab.newSimulator')) {
    event.preventDefault()
    notifyTerminalCapture('tab.newSimulator')
    if (!ensureClientCreationActionAllowed(activeWorktreeId, 'mobile-emulator')) {
      return
    }
    if (!floatingWorkspaceFocused) {
      handleNewSimulatorTab()
    }
    return
  }
  if (
    handleTerminalWorkspaceEditorShortcut({
      event,
      floatingWorkspaceFocused,
      matchShortcut,
      notifyTerminalCapture
    })
  ) {
    return
  }
  if (!event.repeat && matchTabShortcut('tab.newMarkdown')) {
    event.preventDefault()
    notifyTerminalCapture('tab.newMarkdown')
    if (floatingWorkspaceFocused) {
      floatingTerminalCreateActions.createFloatingMarkdownTab()
      return
    }
    void handleNewFile()
    return
  }
  const previewOwnsClose = isAgentTerminalPreviewTarget(event.target)
  if (
    !previewOwnsClose &&
    handleEmptyFloatingWorkspacePanelCloseShortcut(
      useAppStore.getState(),
      event,
      shortcutPlatform,
      keybindings
    )
  ) {
    return
  }
  if (!event.repeat && matchTabShortcut('tab.close')) {
    if (previewOwnsClose || floatingWorkspaceFocused) {
      return
    }
    if (dispatchWorkspaceTabCommand({ type: 'close', context })) {
      event.preventDefault()
      notifyTerminalCapture('tab.close')
    }
    return
  }
  if (!event.repeat && matchTabShortcut('tab.closeAll')) {
    event.preventDefault()
    notifyTerminalCapture('tab.closeAll')
    handleCloseAllFiles()
    return
  }
  if (
    matchesRecentTabSwitcherChord(event, shortcutPlatform, keybindings, {
      context,
      terminalShortcutPolicy
    })
  ) {
    return
  }
  // Claim held repeats, and chords under a modal, without switching, or a terminal receives the shortcut’s byte fallback.
  const claimTabSwitch = (): boolean => {
    event.preventDefault()
    event.stopPropagation()
    event.stopImmediatePropagation()
    return !event.repeat && !(modalCoversWorkspace ??= isModalBackdropShown())
  }
  if (matchShortcut('tab.previousRecent')) {
    if (claimTabSwitch()) {
      dispatchWorkspaceTabCommand({
        type: 'previous-recent',
        floatingPanelOwned: floatingWorkspaceFocused
      })
    }
    return
  }
  const matchDirection = (
    nextAction: KeybindingActionId,
    previousAction: KeybindingActionId
  ): -1 | 1 | null => (matchShortcut(nextAction) ? 1 : matchShortcut(previousAction) ? -1 : null)
  const switchSameTypeDirection = matchDirection('tab.nextSameType', 'tab.previousSameType')
  const switchAllTypesDirection = matchDirection('tab.nextAllTypes', 'tab.previousAllTypes')
  if (switchSameTypeDirection !== null || switchAllTypesDirection !== null) {
    if (!claimTabSwitch()) {
      return
    }
    notifyTerminalCapture(
      switchAllTypesDirection !== null
        ? switchAllTypesDirection === 1
          ? 'tab.nextAllTypes'
          : 'tab.previousAllTypes'
        : switchSameTypeDirection === 1
          ? 'tab.nextSameType'
          : 'tab.previousSameType'
    )
    dispatchWorkspaceTabCommand({
      type: 'switch',
      direction: switchAllTypesDirection ?? switchSameTypeDirection ?? 1,
      scope: switchAllTypesDirection !== null ? 'all-types' : 'same-type',
      floatingPanelOwned: floatingWorkspaceFocused
    })
  }
  const terminalTabDirection = matchDirection('tab.nextTerminal', 'tab.previousTerminal')
  if (terminalTabDirection !== null && claimTabSwitch()) {
    dispatchWorkspaceTabCommand({
      type: 'switch',
      direction: terminalTabDirection,
      scope: 'terminal',
      floatingPanelOwned: floatingWorkspaceFocused
    })
  }
  const moveTabDirection = matchDirection('tab.moveRight', 'tab.moveLeft')
  if (moveTabDirection !== null && claimTabSwitch()) {
    notifyTerminalCapture(moveTabDirection === 1 ? 'tab.moveRight' : 'tab.moveLeft')
    dispatchWorkspaceTabCommand({
      type: 'move',
      direction: moveTabDirection,
      floatingPanelOwned: floatingWorkspaceFocused
    })
  }
  const focusGroupDirection = matchShortcut('tab.focusLeftSplit')
    ? 'left'
    : matchShortcut('tab.focusRightSplit')
      ? 'right'
      : null
  if (focusGroupDirection !== null && !(modalCoversWorkspace ??= isModalBackdropShown())) {
    const sourceBrowserPageId =
      'sourceBrowserPageId' in event && typeof event.sourceBrowserPageId === 'string'
        ? event.sourceBrowserPageId
        : undefined
    if (
      dispatchWorkspaceTabCommand({
        type: 'focus-group',
        direction: focusGroupDirection,
        floatingPanelOwned: floatingWorkspaceFocused,
        sourceBrowserPageId,
        claimOnly: event.repeat
      })
    ) {
      event.preventDefault()
      event.stopPropagation()
      event.stopImmediatePropagation()
    }
  }
}
