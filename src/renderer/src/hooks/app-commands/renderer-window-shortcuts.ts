import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store/index'
import { isMainWindow } from '@/lib/workspace/ownership/window-ownership-client'
import {
  keybindingMatchesAction,
  keybindingMatchesInput
} from '../../../../shared/keybindings/matching'
import type {
  KeybindingActionId,
  KeybindingMatchOptions
} from '../../../../shared/keybindings/types'
import type {
  AppShortcutState,
  ShortcutDispatchInput
} from '@/lib/app-commands/app-command-handlers'
import { shortcutPlatform } from '@/app-shell/chrome/app-window-chrome'
import { showTerminalShortcutCaptureNotification } from '@/lib/notifications/terminal-shortcut-capture-notification'
import { toggleQuickOpenFromShortcut } from './quick-open-command'

// Main's before-input-event router owns these only in the main window; secondary windows run them here.
export const RENDERER_WINDOW_SHORTCUT_ACTION_IDS = [
  'app.settings',
  'worktree.palette',
  'worktree.quickOpen'
] as const satisfies readonly KeybindingActionId[]
type RendererWindowShortcutActionId = (typeof RENDERER_WINDOW_SHORTCUT_ACTION_IDS)[number]

type ShortcutPolicyState = Pick<AppShortcutState, 'keybindings' | 'terminalShortcutPolicy'>

export function notifyTerminalShortcutCapture(
  actionId: KeybindingActionId,
  { keybindings, terminalShortcutPolicy }: ShortcutPolicyState,
  context: KeybindingMatchOptions['context']
): void {
  if (context === 'terminal' && (terminalShortcutPolicy ?? 'orca-first') === 'orca-first') {
    showTerminalShortcutCaptureNotification({ actionId, platform: shortcutPlatform, keybindings })
  }
}

function runRendererWindowShortcut(actionId: RendererWindowShortcutActionId): void {
  const state = useAppStore.getState()
  switch (actionId) {
    case 'app.settings':
      appStoreActions.openSettingsPage()
      return
    case 'worktree.palette':
      if (state.activeModal === 'worktree-palette') {
        appStoreActions.closeModal()
      } else {
        appStoreActions.openModal('worktree-palette')
      }
      return
    case 'worktree.quickOpen':
      toggleQuickOpenFromShortcut({
        activeModal: state.activeModal,
        activeView: state.activeView,
        activeWorktreeId: state.activeWorktreeId,
        openModal: appStoreActions.openModal,
        closeModal: appStoreActions.closeModal
      })
  }
}

export function dispatchRendererWindowShortcut(
  input: ShortcutDispatchInput,
  state: ShortcutPolicyState,
  context: KeybindingMatchOptions['context']
): boolean {
  if (isMainWindow()) {
    return false
  }
  const { keybindings, terminalShortcutPolicy } = state
  const actionId = RENDERER_WINDOW_SHORTCUT_ACTION_IDS.find((id) =>
    keybindingMatchesAction(id, input, shortcutPlatform, keybindings, {
      context,
      terminalShortcutPolicy
    })
  )
  if (!actionId) {
    return false
  }
  // TipTap owns bare Mod+K for links, as in main's native router.
  if (
    input.target instanceof Element &&
    input.target.closest('.rich-markdown-editor') &&
    keybindingMatchesInput('Mod+K', input, shortcutPlatform)
  ) {
    return false
  }
  input.preventDefault()
  notifyTerminalShortcutCapture(actionId, state, context)
  runRendererWindowShortcut(actionId)
  return true
}
