import { useWebClientTerminalResize } from '../viewport/use-web-client-terminal-resize'
import { useRegularTerminalInputFocus } from '../input/focus/use-regular-terminal-input-focus'
import { useTerminalFontZoom } from '../appearance/useTerminalFontZoom'
import { useTerminalKeyboardShortcuts } from '../input/keyboard/terminal-keyboard-hook'
import { useTerminalPaneGlobalEffects } from '../viewport/visibility/use-terminal-pane-global-effects'
import type { TerminalPaneGroups } from './terminal-pane-groups'

export function useTerminalPaneGlobalListeners({
  tabSurface,
  paneHost,
  expansion,
  search,
  rename,
  chat,
  config,
  launch,
  preferences,
  persistence,
  titleActions,
  expandActions,
  closeActions,
  mount
}: Pick<
  TerminalPaneGroups,
  | 'tabSurface'
  | 'paneHost'
  | 'expansion'
  | 'search'
  | 'rename'
  | 'chat'
  | 'config'
  | 'launch'
  | 'preferences'
  | 'persistence'
  | 'titleActions'
  | 'expandActions'
  | 'closeActions'
  | 'mount'
>): void {
  const {
    cwd,
    isActive,
    isActiveRef,
    isRendererVisible,
    isVisible,
    isVisibleRef,
    isWorktreeActive,
    warmRendererWhileHidden,
    tabId,
    worktreeId
  } = tabSurface
  const {
    containerRef,
    managerRef,
    paneCount,
    paneCwdRef,
    paneKittyKeyboardModesRef,
    panePtyBindingsRef,
    paneTransportsRef
  } = paneHost
  const { expandedPaneIdRef } = expansion
  const { searchOpenRef, searchStateRef, focusSearchInput, setSearchOpen } = search
  const { handleStartRename } = rename
  const { effectiveChatViewMode } = chat
  const { keybindings, settings } = config
  const { shouldMeasureHiddenStartup } = launch
  const { macOptionAsAltRef, settingsRef } = preferences
  const { clearPaneScrollback, persistLayoutSnapshot } = persistence
  const { handleClearPaneTitleShortcut } = titleActions
  const { refreshPaneSizes, restoreExpandedLayout, setExpandedPane, toggleExpandPane } =
    expandActions
  const { handleRequestClosePane, handleSearchSelectedText } = closeActions
  const { terminalManager } = mount

  useTerminalFontZoom({ isActive, containerRef, managerRef, settingsRef })
  useTerminalKeyboardShortcuts({
    tabId,
    worktreeId,
    isActive: isActive && Boolean(terminalManager),
    keyboardScopeRef: containerRef,
    managerRef,
    paneTransportsRef,
    panePtyBindingsRef,
    paneCwdRef,
    fallbackCwd: cwd ?? '',
    expandedPaneIdRef,
    setExpandedPane,
    restoreExpandedLayout,
    refreshPaneSizes,
    persistLayoutSnapshot,
    toggleExpandPane,
    setSearchOpen,
    focusSearchInput,
    onSearchSelectedText: handleSearchSelectedText,
    onRequestClosePane: handleRequestClosePane,
    onClearPaneScrollback: clearPaneScrollback,
    onSetTitle: handleStartRename,
    onClearPaneTitle: handleClearPaneTitleShortcut,
    searchOpenRef,
    searchStateRef,
    macOptionAsAltRef,
    paneKittyKeyboardModesRef,
    keybindings,
    terminalShortcutPolicy: settings?.terminalShortcutPolicy ?? 'orca-first',
    terminalFirstShortcutExceptions: settings?.terminalFirstShortcutExceptions
  })
  useTerminalPaneGlobalEffects({
    terminalManager,
    tabId,
    worktreeId,
    cwd,
    isActive,
    isVisible,
    isChatViewMode: effectiveChatViewMode,
    isWorktreeActive,
    isSyncFitEnabled: isRendererVisible || shouldMeasureHiddenStartup,
    warmRendererWhileHidden,
    paneCount,
    managerRef,
    containerRef,
    paneTransportsRef,
    panePtyBindingsRef,
    isActiveRef,
    isVisibleRef,
    expandedPaneIdRef,
    toggleExpandPane,
    persistLayoutSnapshot
  })

  useWebClientTerminalResize({
    terminalManager,
    isActive,
    isVisible,
    managerRef,
    paneTransportsRef
  })

  useRegularTerminalInputFocus({ containerRef, isVisible })
}
