import type { KeyboardEvent } from 'react'
import { pasteNativeChatPlainTextOnMacChord } from '@/components/native-chat/paste/native-chat-plain-text-paste-chord'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import {
  shouldFocusNativeChatInputForPaste,
  shouldRedirectNativeChatTyping
} from '@/lib/text-input/focus/native-chat-typing-redirect'
import { EDITOR_PARK_SCOPE_ATTR } from '@/components/diff-comments/active-diff-comment-drafts'
import { dismissVisibleSparsePresetEditor } from '@/components/sparse/sparse-preset-draft'
import { returnFocusFromBody } from '@/components/languages/focus-return'
import { requestBrowserFocus } from '@/lib/browser/navigation/browser-focus'
import { focusTerminalTabSurface } from '@/lib/pane-manager/pane-focus/focus-terminal-tab-surface'
import { requestNativeChatComposerFocus } from '@/lib/text-input/focus/native-chat-composer-focus-intent'
import { selectWorkspaceShown } from '@/lib/workspace/creation/worktree-creation-surface'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { getStartPageOpener } from '@/store/slices/ui/start-page-opener'

/** Closing the tab: what is typed stays as a draft, and the user is back where they came from. */
export function closeStartPageTab(): void {
  appStoreActions.leaveStartPage({ returns: true })
}

/** Escape first closes a preset being edited under Options, then the tab. */
export function escapeStartPage(): void {
  if (
    !dismissVisibleSparsePresetEditor(
      document.querySelector<HTMLElement>('[data-start-page]:not([hidden])')
    )
  ) {
    closeStartPageTab()
  }
}

// While the arrow keys are at work in the list, they stay there.
const PRESSED_LIST = '[data-worktree-sidebar]:not([data-keyboard-navigation])'

/** What leaving can leave focused: the hidden page, a menu it had open, or the card that was pressed. */
const LEFT_FOCUSED = `:is([data-start-page], [data-start-page] *, [data-radix-popper-content-wrapper] *, ${PRESSED_LIST}, ${PRESSED_LIST} :not(input))`

/** Where a front editor tab takes the keys, as after a dialog (useModalReturnFocus). */
const EDITOR_SURFACE =
  ':is(.monaco-editor textarea, .rich-markdown-editor[contenteditable="true"], .markdown-preview)'

const isFocusUnclaimed = (): boolean => document.activeElement === document.body

/** A menu closes once focus lands outside it, but the front pane may have nothing to focus. */
function closeOpenMenu(): void {
  const menu = document.querySelector('[data-radix-popper-content-wrapper] > [data-state="open"]')
  if (!menu) {
    return
  }
  const focused = document.activeElement
  if (focused instanceof HTMLElement && menu.contains(focused)) {
    focused.blur()
  }
  document.body.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
}

/** However the page was left, the keyboard goes back to the front pane unless something took it. */
export function returnFocusToFrontPane(): void {
  // The panes under the page take focus again once it is off the screen.
  requestAnimationFrame(() => {
    closeOpenMenu()
    const state = useAppStore.getState()
    const { activeWorktreeId } = state
    if (!activeWorktreeId || !selectWorkspaceShown(state, activeWorktreeId)) {
      return
    }
    const tab = state.getActiveTab(activeWorktreeId)
    const focused = document.activeElement
    if (tab && focused instanceof HTMLElement && focused.matches(LEFT_FOCUSED)) {
      focused.blur()
    }
    if (!tab || !isFocusUnclaimed()) {
      return
    }
    if (tab.contentType === 'terminal') {
      focusTerminalTabSurface(
        tab.entityId,
        state.terminalLayoutsByTabId[tab.entityId]?.activeLeafId,
        // A pane that was just shown may have taken it by then.
        { shouldFocus: isFocusUnclaimed, oneShotChatComposerFocus: true, refreshImeContext: true }
      )
      return
    }
    requestNativeChatComposerFocus(tab.id, { onlyIfFocusUnclaimed: true })
    // An editor or a browser has no such handle: back to where the user typed in it, else to its page.
    returnFocusFromBody(getStartPageOpener())
    if (!isFocusUnclaimed()) {
      return
    }
    const pageId = state.browserTabsByWorktree[activeWorktreeId]?.find(
      ({ id }) => id === tab.entityId
    )?.activePageId
    if (pageId) {
      requestBrowserFocus({ pageId, target: 'webview' })
    } else {
      document
        .querySelector<HTMLElement>(
          `[${EDITOR_PARK_SCOPE_ATTR}="${CSS.escape(tab.id)}"] ${EDITOR_SURFACE}`
        )
        ?.focus({ preventScroll: true })
    }
  })
}

/** The name field, wherever it is: the search for an issue, PR or branch has it in its own card. */
export function nameInputOf(page: Element | null | undefined): HTMLElement | null {
  const input = '[data-workspace-name-input]'
  return (
    document.querySelector<HTMLElement>(`[data-workspace-source-panel] ${input}`) ??
    page?.querySelector<HTMLElement>(input) ??
    null
  )
}

/** Where typing starts: the task, or what stands in for it. */
export function focusStartPageField(page: Element | null | undefined): void {
  const field =
    page?.querySelector<HTMLElement>(
      '[data-native-chat-prompt-editor], [data-start-page-command]'
    ) ?? page?.querySelector<HTMLElement>('[data-workspace-name-input]')
  const selection = document.getSelection()
  const keepsCaret = field?.contains(selection?.anchorNode ?? null)
  field?.focus({ preventScroll: true })
  // A box that lost its caret to a click elsewhere would otherwise take it back at the start.
  if (field?.isContentEditable && selection && !keepsCaret) {
    selection.selectAllChildren(field)
    selection.collapseToEnd()
  }
}

/** After a choice under or in the box: back to the page's field, as the chat's own pickers do. */
export function focusOpenStartPage(): void {
  focusStartPageField(document.querySelector('[data-start-page]:not([hidden])'))
}

/** Typing or pasting outside a field goes to the box, as it does in a chat. */
export function routeStartPageKey(event: KeyboardEvent<HTMLElement>): void {
  const isPaste = shouldFocusNativeChatInputForPaste(event, getShortcutPlatform())
  if (!isPaste && !shouldRedirectNativeChatTyping(event, getShortcutPlatform() === 'darwin')) {
    return
  }
  // The browser delivers the key to whatever has focus once this handler is done.
  focusStartPageField(event.currentTarget)
  if (isPaste) {
    pasteNativeChatPlainTextOnMacChord(event)
  }
}
