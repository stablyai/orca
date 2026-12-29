import { useEffect, useState } from 'react'
import { KEYBINDING_DEFINITIONS } from '../../../../../shared/keybindings/definitions'
import { createBareOrShiftOnlyKeybindingMatcher } from '@/hooks/app-commands/global-keybinding-fast-path'
import { createKeyboardDoubleTapReader } from '@/hooks/app-commands/keyboard-double-tap-reader'
import { handleTerminalWorkspaceKeyDown } from './terminal-workspace-keydown'
import type { TerminalActivationController } from '../tab-lifecycle/use-terminal-activation-actions'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import { registerSequenceActionRunner } from '@/lib/keyboard/keybinding-sequence-state'
import { createWorkspaceTabSequenceRunner } from './terminal-workspace-sequence-runner'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { handleStartPageTabKeyDown } from '@/components/start-page/start-page-tab-shortcuts'
import { selectWorktreeCreationSurfaceShown } from '@/lib/workspace/creation/worktree-creation-surface'
import { selectStartPageShown } from '@/store/slices/ui/start-page-state'
import { reopenClosedWorkspaceTab } from '../tab-lifecycle/reopen-closed-workspace-tab'
import { showClientCreationActionError } from '@/lib/workspace/creation/surface-policy/client-creation-action-error'
import { isFloatingWorkspaceKeyTarget } from '@/store/workspaces/floating/floating-workspace-terminal-actions'

const TAB_AND_EDITOR_ACTION_IDS = KEYBINDING_DEFINITIONS.filter(
  ({ scope }) => scope === 'tabs' || scope === 'editor'
).map(({ id }) => id)
const NO_PLUGIN_COMMANDS = [] as const

function isWorkspaceViewShown(state: AppState): boolean {
  return state.activeView === 'terminal' && !selectWorktreeCreationSurfaceShown(state)
}

function reopenLastClosedTab(): void {
  try {
    reopenClosedWorkspaceTab(null)
  } catch (error) {
    showClientCreationActionError(error)
  }
}

export function useTerminalKeyboardShortcuts(controller: TerminalActivationController): void {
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
  // Outlives the keydown listener, whose refreshes must not drop a half-finished gesture.
  const [doubleTapReader] = useState(createKeyboardDoubleTapReader)
  useEffect(() => {
    addAppKeyListener('keyup', doubleTapReader.readKeyUp)
    window.addEventListener('blur', doubleTapReader.reset)
    return () => {
      removeAppKeyListener('keyup', doubleTapReader.readKeyUp)
      window.removeEventListener('blur', doubleTapReader.reset)
    }
  }, [doubleTapReader])
  useEffect(() => {
    const isMac = navigator.userAgent.includes('Mac')
    const shortcutPlatform: NodeJS.Platform = isMac
      ? 'darwin'
      : navigator.userAgent.includes('Windows')
        ? 'win32'
        : 'linux'
    const canSkipPlainKeystroke = createBareOrShiftOnlyKeybindingMatcher(
      shortcutPlatform,
      TAB_AND_EDITOR_ACTION_IDS
    )
    const onKeyDown = (event: KeyboardEvent): void => {
      const detected = doubleTapReader.readKeyDown(event)
      // An earlier listener already acted on this double tap.
      if (detected && event.defaultPrevented) {
        return
      }
      if (!detected && canSkipPlainKeystroke(event, keybindings, NO_PLUGIN_COMMANDS)) {
        return
      }
      const inFloatingWorkspace = isFloatingWorkspaceKeyTarget(event.target)
      if (
        !inFloatingWorkspace &&
        selectStartPageShown(useAppStore.getState()) &&
        !handleStartPageTabKeyDown(event, shortcutPlatform, keybindings, reopenLastClosedTab, {
          doubleTapModifier: detected?.modifier,
          mobileEmulatorEnabled
        })
      ) {
        return
      }
      // The workbench stays mounted behind other pages; do not act on tabs the user cannot see.
      if (isWorkspaceViewShown(useAppStore.getState()) || inFloatingWorkspace) {
        handleTerminalWorkspaceKeyDown(event, controller, shortcutPlatform, detected?.modifier)
      }
    }
    addAppKeyListener('keydown', onKeyDown)
    const unregisterTabSequenceRunner = registerSequenceActionRunner(
      'workspace-tabs',
      createWorkspaceTabSequenceRunner({
        controller,
        isWorkspaceVisible: (context) =>
          context.floatingWorkspaceFocused || isWorkspaceViewShown(useAppStore.getState())
      })
    )
    return () => {
      unregisterTabSequenceRunner()
      removeAppKeyListener('keydown', onKeyDown)
    }
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- preserve the original listener refresh contract across extraction.
  }, [
    activeWorktreeId,
    doubleTapReader,
    handleNewBrowserTab,
    handleNewBrowserTabSplitRight,
    handleNewSimulatorTab,
    handleNewFile,
    handleNewTab,
    handleCloseAllFiles,
    keybindings,
    mobileEmulatorEnabled,
    terminalShortcutPolicy
  ])
}
