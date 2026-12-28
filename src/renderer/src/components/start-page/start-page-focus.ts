import { focusStartPageField } from '@/lib/workspace/creation/start-page-field-focus'
import type { KeyboardEvent } from 'react'
import { pasteNativeChatPlainTextOnMacChord } from '@/components/native-chat/paste/native-chat-plain-text-paste-chord'
import { APP_MENU_PASTE_EVENT } from '@/lib/clipboard/menu/app-menu-paste'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import {
  ownsNativeChatKeys,
  shouldFocusNativeChatInputForPaste,
  shouldRedirectNativeChatTyping
} from '@/lib/text-input/focus/native-chat-typing-redirect'
import { EDITOR_PARK_SCOPE_ATTR } from '@/components/diff-comments/active-diff-comment-drafts'
import { returnFocusFromBody } from '@/components/languages/focus-return'
import { requestBrowserFocus } from '@/lib/browser/navigation/browser-focus'
import { focusTerminalTabSurface } from '@/lib/pane-manager/pane-focus/focus-terminal-tab-surface'
import { requestNativeChatComposerFocus } from '@/lib/text-input/focus/native-chat-composer-focus-intent'
import {
  hasVisiblePendingCreation,
  selectWorkspaceShown
} from '@/lib/workspace/creation/worktree-creation-surface'
import {
  isSecondarySidebarWindow,
  isSingleWorkspaceWindow
} from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { getStartPageOpener } from '@/store/slices/ui/start-page-opener'
import { shownStartPage } from '@/store/slices/ui/start-page-state'

/** Closing the page: what is typed stays as a draft, and the user is back where they came from. */
export function closeStartPage(): void {
  const state = useAppStore.getState()
  const page = shownStartPage(state.startPages)
  if (
    !page ||
    // When no workspace or creation sits underneath, the start page is the home surface.
    (page.returnTo === 'terminal' &&
      state.activeWorktreeId === null &&
      !hasVisiblePendingCreation(state) &&
      !isSingleWorkspaceWindow() &&
      !isSecondarySidebarWindow())
  ) {
    return
  }
  appStoreActions.leaveStartPage({ returns: true })
}

// While the arrow keys are at work in the list, they stay there.
const PRESSED_LIST = '[data-worktree-sidebar]:not([data-keyboard-navigation])'

/** What leaving can leave focused: the hidden page, a menu it had open, or the card that was pressed. */
const LEFT_FOCUSED = `:is([data-start-page], [data-start-page] *, [data-radix-popper-content-wrapper] *, ${PRESSED_LIST}, ${PRESSED_LIST} :not(input))`

/** Where a front editor tab takes the keys, as after a dialog (useModalReturnFocus). */
const EDITOR_SURFACE =
  ':is(.monaco-editor textarea, .rich-markdown-editor[contenteditable="true"], .markdown-preview)'

const isFocusUnclaimed = (): boolean => document.activeElement === document.body

const shownPageTrigger = (menuId: string): string =>
  `[data-start-page]:not([hidden]) [aria-controls="${CSS.escape(menuId)}"]`

/** A menu closes once focus lands outside it, but the front pane may have nothing to focus. */
function closeOpenMenu(): void {
  const menus = document.querySelectorAll(
    '[data-radix-popper-content-wrapper] > [data-state="open"]'
  )
  // Another page can come up with its options open; those are not what was left behind.
  const menu = [...menus].find(({ id }) => !document.querySelector(shownPageTrigger(id)))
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

/** Typing or pasting outside a field goes to the box, as it does in a chat. */
export function routeStartPageKey(event: KeyboardEvent<HTMLElement>): void {
  // React also sends keys here from the page's popovers, which keep their own.
  if (!(event.target instanceof Node) || !event.currentTarget.contains(event.target)) {
    return
  }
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

/** macOS hands Cmd+V to the app menu instead, whose paste goes to whatever has focus after this event. */
export function routeStartPageMenuPaste(page: HTMLElement): () => void {
  const onMenuPaste = (event: Event): void => {
    const focused = document.activeElement
    if (!event.defaultPrevented && page.contains(focused) && !ownsNativeChatKeys(focused)) {
      focusStartPageField(page)
    }
  }
  window.addEventListener(APP_MENU_PASTE_EVENT, onMenuPaste)
  return () => window.removeEventListener(APP_MENU_PASTE_EVENT, onMenuPaste)
}
