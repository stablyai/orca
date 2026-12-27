import type { KeybindingActionId } from '#shared/keybindings/types'
import type { SequenceActionRunner } from '@/lib/keyboard/keybinding-sequence-state'
import { isModalBackdropShown } from '@/lib/overlay-interaction/visible-overlay'
import {
  ensureClientCreationActionAllowed,
  showClientCreationActionError
} from '@/lib/workspace/creation/surface-policy/client-creation-action-error'
import { dispatchWorkspaceTabCommand } from '@/lib/workspace/tabs/workspace-tab-commands'
import { reopenClosedWorkspaceTab } from '../tab-lifecycle/reopen-closed-workspace-tab'
import type { TerminalActivationController } from '../tab-lifecycle/use-terminal-activation-actions'

export function createWorkspaceTabSequenceRunner(args: {
  controller: Pick<
    TerminalActivationController,
    | 'activeWorktreeId'
    | 'handleCloseAllFiles'
    | 'handleNewBrowserTab'
    | 'handleNewBrowserTabSplitRight'
    | 'handleNewFile'
    | 'handleNewSimulatorTab'
    | 'handleNewTab'
    | 'mobileEmulatorEnabled'
  >
  isWorkspaceVisible: () => boolean
}): SequenceActionRunner {
  const { controller, isWorkspaceVisible } = args
  return (actionId: KeybindingActionId): boolean => {
    const {
      activeWorktreeId,
      handleCloseAllFiles,
      handleNewBrowserTab,
      handleNewBrowserTabSplitRight,
      handleNewFile,
      handleNewSimulatorTab,
      handleNewTab,
      mobileEmulatorEnabled
    } = controller
    if (!activeWorktreeId || !isWorkspaceVisible() || isModalBackdropShown()) {
      return false
    }
    const runners = new Map<KeybindingActionId, () => boolean>([
      [
        'tab.newTerminal',
        () => {
          handleNewTab()
          return true
        }
      ],
      [
        'tab.newBrowser',
        () => {
          if (ensureClientCreationActionAllowed(activeWorktreeId, 'managed-browser')) {
            handleNewBrowserTab()
          }
          return true
        }
      ],
      [
        'tab.newBrowserSplitRight',
        () => {
          if (ensureClientCreationActionAllowed(activeWorktreeId, 'managed-browser')) {
            handleNewBrowserTabSplitRight()
          }
          return true
        }
      ],
      [
        'tab.newSimulator',
        () => {
          if (
            mobileEmulatorEnabled &&
            ensureClientCreationActionAllowed(activeWorktreeId, 'mobile-emulator')
          ) {
            handleNewSimulatorTab()
          }
          return true
        }
      ],
      [
        'tab.newMarkdown',
        () => {
          void handleNewFile()
          return true
        }
      ],
      [
        'tab.reopenClosed',
        () => {
          try {
            reopenClosedWorkspaceTab(activeWorktreeId)
          } catch (error) {
            showClientCreationActionError(error)
          }
          return true
        }
      ],
      ['tab.close', () => dispatchWorkspaceTabCommand({ type: 'close', context: 'app' })],
      [
        'tab.closeAll',
        () => {
          handleCloseAllFiles()
          return true
        }
      ],
      [
        'tab.nextSameType',
        () => {
          dispatchWorkspaceTabCommand({
            type: 'switch',
            direction: 1,
            scope: 'same-type',
            floatingPanelOwned: false
          })
          return true
        }
      ],
      [
        'tab.previousSameType',
        () => {
          dispatchWorkspaceTabCommand({
            type: 'switch',
            direction: -1,
            scope: 'same-type',
            floatingPanelOwned: false
          })
          return true
        }
      ],
      [
        'tab.nextAllTypes',
        () => {
          dispatchWorkspaceTabCommand({
            type: 'switch',
            direction: 1,
            scope: 'all-types',
            floatingPanelOwned: false
          })
          return true
        }
      ],
      [
        'tab.previousAllTypes',
        () => {
          dispatchWorkspaceTabCommand({
            type: 'switch',
            direction: -1,
            scope: 'all-types',
            floatingPanelOwned: false
          })
          return true
        }
      ],
      [
        'tab.nextTerminal',
        () => {
          dispatchWorkspaceTabCommand({
            type: 'switch',
            direction: 1,
            scope: 'terminal',
            floatingPanelOwned: false
          })
          return true
        }
      ],
      [
        'tab.previousTerminal',
        () => {
          dispatchWorkspaceTabCommand({
            type: 'switch',
            direction: -1,
            scope: 'terminal',
            floatingPanelOwned: false
          })
          return true
        }
      ],
      [
        'tab.moveRight',
        () => {
          dispatchWorkspaceTabCommand({
            type: 'move',
            direction: 1,
            floatingPanelOwned: false
          })
          return true
        }
      ],
      [
        'tab.moveLeft',
        () => {
          dispatchWorkspaceTabCommand({
            type: 'move',
            direction: -1,
            floatingPanelOwned: false
          })
          return true
        }
      ]
    ])
    return runners.get(actionId)?.() ?? false
  }
}
