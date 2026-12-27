import type { KeybindingActionId } from '#shared/keybindings/types'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'
import { floatingTerminalCreateActions } from '@/components/floating-terminal/workspace/use-floating-terminal-create-actions'
import {
  ORCA_EDITOR_REQUEST_CMD_SAVE_EVENT,
  type EditorRequestCmdSaveDetail
} from '@/lib/editor/autosave/editor-autosave'
import type {
  SequenceActionContext,
  SequenceActionRegistration
} from '@/lib/keyboard/keybinding-sequence-state'
import { isModalBackdropShown } from '@/lib/overlay-interaction/visible-overlay'
import {
  ensureClientCreationActionAllowed,
  showClientCreationActionError
} from '@/lib/workspace/creation/surface-policy/client-creation-action-error'
import { dispatchWorkspaceTabCommand } from '@/lib/workspace/tabs/workspace-tab-commands'
import { useAppStore } from '@/store/index'
import { runAfterEditorFramesFlush } from '@/store/slices/editor/buffers/editor-pending-flush'
import { getEditorCmdSaveFileId } from '@/components/editor/save/commands/editor-cmd-save-target'
import { canToggleChangesModeForFile } from '@/components/editor/view-mode/editor-panel-file-mode'
import { fileHasGitBaseline } from '@/components/editor/view-mode/changes-mode-git-baseline'
import { retirePendingEditorFocusRequest } from '@/components/editor/commands/pending-editor-focus-request'
import { reopenClosedWorkspaceTab } from '../tab-lifecycle/reopen-closed-workspace-tab'
import type { TerminalActivationController } from '../tab-lifecycle/use-terminal-activation-actions'

const WORKSPACE_TAB_SEQUENCE_ACTIONS = new Set<KeybindingActionId>([
  'tab.newTerminal',
  'tab.newBrowser',
  'tab.newBrowserSplitRight',
  'tab.newSimulator',
  'tab.newMarkdown',
  'tab.reopenClosed',
  'tab.close',
  'tab.closeAll',
  'tab.nextSameType',
  'tab.previousSameType',
  'tab.nextAllTypes',
  'tab.previousAllTypes',
  'tab.nextTerminal',
  'tab.previousTerminal',
  'tab.moveRight',
  'tab.moveLeft',
  'editor.save',
  'editor.toggleWordWrap',
  'editor.toggleChangesView'
])

function runWorkspaceEditorSequenceAction(
  actionId: KeybindingActionId,
  floatingWorkspaceFocused: boolean
): boolean {
  const state = useAppStore.getState()
  if (actionId === 'editor.save') {
    const requestedFileId = getEditorCmdSaveFileId(state, floatingWorkspaceFocused)
    if (!requestedFileId) {
      return false
    }
    window.dispatchEvent(
      new CustomEvent<EditorRequestCmdSaveDetail>(ORCA_EDITOR_REQUEST_CMD_SAVE_EVENT, {
        detail: { fileId: requestedFileId }
      })
    )
    return true
  }
  if (actionId === 'editor.toggleWordWrap') {
    if (state.activeTabType !== 'editor' || !state.activeFileId) {
      return false
    }
    const activeFile = state.openFiles.find((file) => file.id === state.activeFileId)
    if (activeFile?.mode === 'diff') {
      void state.updateSettings({ diffWordWrap: state.settings?.diffWordWrap !== true })
    } else {
      void state.updateSettings({ editorWordWrap: state.settings?.editorWordWrap === false })
    }
    return true
  }
  if (actionId === 'editor.toggleChangesView') {
    const fileId = getEditorCmdSaveFileId(state, floatingWorkspaceFocused)
    const file = fileId ? state.openFiles.find((candidate) => candidate.id === fileId) : undefined
    if (!file || !canToggleChangesModeForFile(file) || !fileHasGitBaseline(state, file)) {
      return false
    }
    const nextMode = state.editorViewMode[file.id] === 'changes' ? 'edit' : 'changes'
    runAfterEditorFramesFlush(state, [file.id], () => {
      retirePendingEditorFocusRequest(file.id)
      state.setEditorViewMode(file.id, nextMode)
    })
    return true
  }
  return false
}

function runTabNavigationSequenceAction(
  actionId: KeybindingActionId,
  floatingPanelOwned: boolean
): boolean {
  const switchCommand = new Map<
    KeybindingActionId,
    { direction: 1 | -1; scope: 'same-type' | 'all-types' | 'terminal' }
  >([
    ['tab.nextSameType', { direction: 1, scope: 'same-type' }],
    ['tab.previousSameType', { direction: -1, scope: 'same-type' }],
    ['tab.nextAllTypes', { direction: 1, scope: 'all-types' }],
    ['tab.previousAllTypes', { direction: -1, scope: 'all-types' }],
    ['tab.nextTerminal', { direction: 1, scope: 'terminal' }],
    ['tab.previousTerminal', { direction: -1, scope: 'terminal' }]
  ]).get(actionId)
  if (switchCommand) {
    dispatchWorkspaceTabCommand({ type: 'switch', ...switchCommand, floatingPanelOwned })
    return true
  }
  if (actionId === 'tab.moveRight' || actionId === 'tab.moveLeft') {
    dispatchWorkspaceTabCommand({
      type: 'move',
      direction: actionId === 'tab.moveRight' ? 1 : -1,
      floatingPanelOwned
    })
    return true
  }
  return false
}

type WorkspaceTabSequenceController = Pick<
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

function runTabLifecycleSequenceAction(
  actionId: KeybindingActionId,
  controller: WorkspaceTabSequenceController,
  targetWorktreeId: string,
  floatingWorkspaceFocused: boolean
): boolean {
  if (actionId === 'tab.newTerminal') {
    if (floatingWorkspaceFocused) {
      floatingTerminalCreateActions.createFloatingTerminalTab()
    } else {
      controller.handleNewTab()
    }
    return true
  }
  if (actionId === 'tab.newBrowser') {
    if (ensureClientCreationActionAllowed(targetWorktreeId, 'managed-browser')) {
      if (floatingWorkspaceFocused) {
        floatingTerminalCreateActions.createFloatingBrowserTab()
      } else {
        controller.handleNewBrowserTab()
      }
    }
    return true
  }
  if (actionId === 'tab.newBrowserSplitRight') {
    if (
      !floatingWorkspaceFocused &&
      ensureClientCreationActionAllowed(targetWorktreeId, 'managed-browser')
    ) {
      controller.handleNewBrowserTabSplitRight()
    }
    return true
  }
  if (actionId === 'tab.newSimulator') {
    if (
      !floatingWorkspaceFocused &&
      controller.mobileEmulatorEnabled &&
      ensureClientCreationActionAllowed(targetWorktreeId, 'mobile-emulator')
    ) {
      controller.handleNewSimulatorTab()
    }
    return true
  }
  if (actionId === 'tab.newMarkdown') {
    if (floatingWorkspaceFocused) {
      floatingTerminalCreateActions.createFloatingMarkdownTab()
    } else {
      void controller.handleNewFile()
    }
    return true
  }
  if (actionId === 'tab.close') {
    return floatingWorkspaceFocused
      ? false
      : dispatchWorkspaceTabCommand({ type: 'close', context: 'app' })
  }
  if (actionId === 'tab.closeAll') {
    controller.handleCloseAllFiles()
    return true
  }
  return false
}

export function createWorkspaceTabSequenceRunner(args: {
  controller: WorkspaceTabSequenceController
  isWorkspaceVisible: () => boolean
}): SequenceActionRegistration {
  const { controller, isWorkspaceVisible } = args

  const canRun = (actionId: KeybindingActionId, context: SequenceActionContext): boolean => {
    if (!WORKSPACE_TAB_SEQUENCE_ACTIONS.has(actionId) || isModalBackdropShown()) {
      return false
    }
    const { floatingWorkspaceFocused } = context
    if (!floatingWorkspaceFocused && !isWorkspaceVisible()) {
      return false
    }
    if (actionId === 'tab.reopenClosed') {
      return true
    }
    if (floatingWorkspaceFocused) {
      return actionId !== 'tab.newBrowserSplitRight' && actionId !== 'tab.newSimulator'
    }
    return Boolean(controller.activeWorktreeId)
  }

  return {
    canRun,
    run: (actionId, context) => {
      if (!canRun(actionId, context)) {
        return false
      }
      const { floatingWorkspaceFocused } = context
      if (
        actionId === 'editor.save' ||
        actionId === 'editor.toggleWordWrap' ||
        actionId === 'editor.toggleChangesView'
      ) {
        return runWorkspaceEditorSequenceAction(actionId, floatingWorkspaceFocused)
      }
      if (actionId === 'tab.reopenClosed') {
        try {
          reopenClosedWorkspaceTab(
            floatingWorkspaceFocused ? FLOATING_TERMINAL_WORKTREE_ID : controller.activeWorktreeId
          )
        } catch (error) {
          showClientCreationActionError(error)
        }
        return true
      }
      if (runTabNavigationSequenceAction(actionId, floatingWorkspaceFocused)) {
        return true
      }
      const targetWorktreeId = floatingWorkspaceFocused
        ? FLOATING_TERMINAL_WORKTREE_ID
        : controller.activeWorktreeId
      return targetWorktreeId
        ? runTabLifecycleSequenceAction(
            actionId,
            controller,
            targetWorktreeId,
            floatingWorkspaceFocused
          )
        : false
    }
  }
}
