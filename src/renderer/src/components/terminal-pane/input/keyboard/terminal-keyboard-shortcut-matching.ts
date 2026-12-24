import type { ManagedPane } from '@/lib/pane-manager/pane-manager-types'
import { safeFind } from '../../search/terminal-search-safe-find'
import { buildTerminalSearchOptions } from '../../search/terminal-search-options'

import { keybindingMatchesAction } from '../../../../../../shared/keybindings/matching'
import { keyTokenFromInput } from '../../../../../../shared/keybindings/input-key-identities'
import type {
  KeybindingOverrides,
  KeybindingPlatform,
  TerminalShortcutPolicy
} from '../../../../../../shared/keybindings/types'
import { isFindQueryTooLarge } from '@/lib/text-search/find-query-bounds'

import { isInsideNativeChatCover } from '../../chat/native-chat-covered-pane'

const INTERACTIVE_NON_TERMINAL_CONTROL_SELECTOR =
  'button, a[href], [role="menu"], [role="menuitem"], [role="listbox"], [role="option"], [role="slider"], [role="tab"], [role="tablist"]'

export function shouldYieldTerminalShortcutToTarget(
  e: KeyboardEvent,
  actionType: string,
  platform: KeybindingPlatform,
  keybindings?: KeybindingOverrides
): boolean {
  const isTerminalSurfaceAction = actionType === 'sendInput' || actionType === 'scrollViewport'
  if (
    isInsideNativeChatCover(e.target) &&
    (isTerminalSurfaceAction ||
      actionType === 'toggleSearch' ||
      actionType === 'selectAll' ||
      actionType === 'copySelection' ||
      keybindingMatchesAction('chat.find', e, platform, keybindings))
  ) {
    return true
  }
  return (
    isTerminalSurfaceAction &&
    (e.key === 'Home' || e.key === 'End') &&
    e.target instanceof Element &&
    (e.target.closest(INTERACTIVE_NON_TERMINAL_CONTROL_SELECTOR) !== null ||
      (e.target.closest('[role="dialog"]') !== null && e.target.closest('.xterm') === null))
  )
}

export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false
  }
  if (target.classList.contains('xterm-helper-textarea')) {
    return false
  }
  if (target.isContentEditable) {
    return true
  }
  return (
    target.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]') !==
    null
  )
}

export type SearchState = { query: string; caseSensitive: boolean; regex: boolean }
export type SearchNavigationDirection = 'next' | 'previous'

export function matchSearchNavigate(
  e: Pick<KeyboardEvent, 'key' | 'code' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey'>,
  platform: KeybindingPlatform,
  searchOpen: boolean,
  searchState: SearchState
): SearchNavigationDirection | null {
  if (e.altKey) {
    return null
  }
  const mod = platform === 'darwin' ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey
  if (!mod || keyTokenFromInput(e, platform) !== 'G' || !searchOpen || !searchState.query) {
    return null
  }
  if (isFindQueryTooLarge(searchState.query)) {
    return null
  }
  return e.shiftKey ? 'previous' : 'next'
}

export function runTerminalSearchNavigation(
  pane: Pick<ManagedPane, 'searchAddon'>,
  direction: SearchNavigationDirection,
  searchState: SearchState
): boolean {
  const options = buildTerminalSearchOptions(searchState)
  return direction === 'next'
    ? safeFind(
        (term, findOptions) => pane.searchAddon.findNext(term, findOptions),
        searchState.query,
        options
      )
    : safeFind(
        (term, findOptions) => pane.searchAddon.findPrevious(term, findOptions),
        searchState.query,
        options
      )
}

export function matchFileSearchShortcut(
  e: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'repeat'>,
  platform: KeybindingPlatform,
  keybindings?: KeybindingOverrides,
  terminalShortcutPolicy: TerminalShortcutPolicy = 'orca-first'
): boolean {
  if (e.repeat) {
    return false
  }
  return keybindingMatchesAction('sidebar.search.toggle', e, platform, keybindings, {
    context: 'terminal',
    terminalShortcutPolicy
  })
}
