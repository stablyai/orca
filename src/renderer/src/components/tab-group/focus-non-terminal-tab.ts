import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import { requestNativeChatComposerFocus } from '@/lib/text-input/focus/native-chat-composer-focus-intent'
import { selectWorkspaceShown } from '@/lib/workspace/creation/worktree-creation-surface'
import { useAppStore } from '@/store'
import { isEditorTabContentType } from '@/store/slices/editor/tabs/editor-tab-content-type'
import { selectFloatingWorkspacePanelVisible } from '@/store/workspaces/floating/floating-workspace-panel-selector'
import { focusFrontPane } from './front-pane-focus'

export function isFocusableTabContent(type: Tab['contentType']): boolean {
  return (
    type === 'terminal' ||
    type === 'agent-session' ||
    type === 'room' ||
    type === 'simulator' ||
    type === 'browser' ||
    isEditorTabContentType(type)
  )
}

/** The input a click on the screen focuses; there is none until a device is live. */
function focusSimulatorScreen(tabId: string): void {
  document
    .querySelector<HTMLElement>(
      `[data-emulator-pane="${CSS.escape(tabId)}"] [data-emulator-keyboard-proxy]`
    )
    ?.focus({ preventScroll: true })
}

export function focusNonTerminalTab(worktreeId: string, tab: Tab): void {
  if (tab.contentType === 'agent-session' || tab.contentType === 'room') {
    requestNativeChatComposerFocus(tab.id)
    return
  }
  requestAnimationFrame(() => {
    const current = useAppStore.getState()
    const visible =
      worktreeId === FLOATING_TERMINAL_WORKTREE_ID
        ? selectFloatingWorkspacePanelVisible(current)
        : selectWorkspaceShown(current, worktreeId)
    if (!visible || current.getActiveTab(worktreeId)?.id !== tab.id) {
      return
    }
    if (tab.contentType === 'simulator') {
      focusSimulatorScreen(tab.id)
    } else {
      focusFrontPane(worktreeId, null, { waitForContent: true })
    }
  })
}
