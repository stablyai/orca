import { SIDEBAR_SWIPE_OWNER_ATTRIBUTE } from '../document/surface-input/sidebar-swipe-handoff'

// Plant markup before document startup reads its host-scoped elements.
// The grid and its selection decide their own swipes and hand the page a sidebar swipe, so they carry
// the owner mark; the empty ground under a short grid has no listener and stays the page's.
export const TERMINAL_DOCUMENT_MARKUP = `<div id="terminal-container">
  <div id="terminal-surface" ${SIDEBAR_SWIPE_OWNER_ATTRIBUTE}></div>
</div>
<div id="scroll-indicator"><div id="scroll-thumb"></div></div>
<div id="selection-overlay" ${SIDEBAR_SWIPE_OWNER_ATTRIBUTE}>
  <div id="sel-handle-start" class="sel-handle start"></div>
  <div id="sel-handle-end" class="sel-handle end"></div>
  <div id="sel-menu">
    <button id="sel-menu-copy">Copy</button>
    <button id="sel-menu-all">Select all</button>
  </div>
</div>`
