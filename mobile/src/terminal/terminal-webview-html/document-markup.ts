import { translate } from '../../i18n/mobile-i18n'
import { SIDEBAR_SWIPE_OWNER_ATTRIBUTE } from '../document/surface-input/sidebar-swipe-handoff'

export type TerminalSelectionMenuLabels = {
  copy: string
  selectAll: string
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

// Plant markup before document startup reads its host-scoped elements.
// The grid and its selection decide their own swipes and hand the page a sidebar swipe, so they carry
// the owner mark; the empty ground under a short grid has no listener and stays the page's.
export function terminalDocumentMarkup(labels?: TerminalSelectionMenuLabels): string {
  const copy = escapeHtml(labels?.copy ?? 'Copy')
  const selectAll = escapeHtml(labels?.selectAll ?? 'Select all')
  return `<div id="terminal-container">
  <div id="terminal-surface" ${SIDEBAR_SWIPE_OWNER_ATTRIBUTE}></div>
</div>
<div id="scroll-indicator"><div id="scroll-thumb"></div></div>
<div id="selection-overlay" ${SIDEBAR_SWIPE_OWNER_ATTRIBUTE}>
  <div id="sel-handle-start" class="sel-handle start"></div>
  <div id="sel-handle-end" class="sel-handle end"></div>
  <div id="sel-menu">
    <button id="sel-menu-copy">${copy}</button>
    <button id="sel-menu-all">${selectAll}</button>
  </div>
</div>`
}

export const TERMINAL_DOCUMENT_MARKUP = terminalDocumentMarkup()

export function localizeTerminalSelectionMenu(root: ParentNode): void {
  const copyButton = root.querySelector('#sel-menu-copy')
  if (copyButton) {
    copyButton.textContent = translate('common.copy', 'Copy')
  }
  const selectAllButton = root.querySelector('#sel-menu-all')
  if (selectAllButton) {
    selectAllButton.textContent = translate('session.terminalSelection.selectAll', 'Select all')
  }
}
