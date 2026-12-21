import type { TopLevelView } from '../../../../shared/ui-chrome/ui-chrome-types'
import type { WorkspaceVisibleTabType } from '../../../../shared/workspace-layout/tab-groups/tab-types'

function closestFocusedElement(element: unknown, selector: string): unknown {
  if (
    typeof element === 'object' &&
    element !== null &&
    'closest' in element &&
    typeof element.closest === 'function'
  ) {
    return element.closest(selector)
  }
  return null
}

const BROWSER_PAGE_ID_ATTRIBUTES = [
  'data-browser-page-pane-id',
  'data-browser-page-viewport-id',
  'data-browser-page-menu-id'
]

/** Resolve browser page focus from page, address bar/toolbar or external menu, which may live outside the pane. */
export function focusedBrowserPageId(activeElement: unknown): string | null {
  for (const attribute of BROWSER_PAGE_ID_ATTRIBUTES) {
    const owner = closestFocusedElement(activeElement, `[${attribute}]`)
    if (
      typeof owner === 'object' &&
      owner !== null &&
      'getAttribute' in owner &&
      typeof owner.getAttribute === 'function'
    ) {
      const browserPageId: unknown = owner.getAttribute(attribute)
      return typeof browserPageId === 'string' ? browserPageId : null
    }
  }
  return null
}

function hasClass(element: unknown, token: string): boolean {
  if (typeof element !== 'object' || element === null || !('classList' in element)) {
    return false
  }
  const { classList } = element
  if (
    typeof classList === 'object' &&
    classList !== null &&
    'contains' in classList &&
    typeof classList.contains === 'function'
  ) {
    return Boolean(classList.contains(token))
  }
  return false
}

/** Zoom belongs to the focused surface within the current workspace. */
export function resolveZoomTarget(args: {
  activeView: TopLevelView
  activeTabType: WorkspaceVisibleTabType
  activeElement: unknown
}): 'terminal' | 'editor' | 'simulator' | 'chat' | 'browser' | 'ui' {
  const { activeView, activeTabType, activeElement } = args
  const terminalInputFocused = hasClass(activeElement, 'xterm-helper-textarea')
  const chatFocused = Boolean(closestFocusedElement(activeElement, '[data-native-chat-root]'))
  const botItemPaneFocused = Boolean(closestFocusedElement(activeElement, '[data-bot-item-pane]'))
  const editorFocused = Boolean(
    closestFocusedElement(
      activeElement,
      '.monaco-editor, .diff-editor, .markdown-preview, .rich-markdown-editor, .rich-markdown-editor-shell'
    )
  )

  // Address-bar/toolbar focus zooms its page; floating browsers can own focus over Tasks/Settings.
  if (focusedBrowserPageId(activeElement)) {
    return 'browser'
  }
  if (botItemPaneFocused) {
    return 'chat'
  }
  if (activeView !== 'terminal') {
    return 'ui'
  }
  if (activeTabType === 'simulator') {
    return 'simulator'
  }
  // Why: with focus outside the pane, the chord belongs to Orca's own zoom.
  if (activeTabType === 'browser') {
    return 'ui'
  }
  if (chatFocused) {
    return 'chat'
  }
  if (activeTabType === 'editor' || editorFocused) {
    return 'editor'
  }
  // After focus moves to app chrome, app zoom owns the chord even if a terminal remains visible.
  if (terminalInputFocused) {
    return 'terminal'
  }
  return 'ui'
}
