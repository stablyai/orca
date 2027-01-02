import { readUnfocusedCodexComposer } from '../../agent-state-rules/codex-screen-predicates'
import { isCursorInAgentComposer } from '../input/agent-composer-draft-reader'
import type { TerminalScreens } from '../output/terminal-screens'
import { showsOpenCodexMenu } from './codex-open-menu'

// The add and hide buttons that end the tab row of Codex's sidebar.
const CODEX_SIDEBAR_TABS_RE = /\+ {2}\u203A$/
const CODEX_COMMAND_CENTER_RE = /^ *(?:Command Center|Agent command center)\b/

/** Whether text typed now misses an empty composer: it goes to Codex's Command Center, its sidebar
 *  (side chats, subagents, files) or a menu, or behind a draft. False when the screen does not say. */
export function isCodexInputElsewhere(
  screens: Pick<TerminalScreens, 'wholeModel'>,
  ptyId: string
): boolean {
  const pane = screens.wholeModel(ptyId)?.emulator.getCursorLineContext()
  if (!pane) {
    return false
  }
  const top = pane.rows[0]?.trimEnd() ?? ''
  const rows = [...pane.rows, ...pane.rowsBelow]
  // Codex shows its cursor only in the composer or search box that takes the text.
  if (pane.cursorHidden && (pane.paneColumns || readUnfocusedCodexComposer(rows) !== 'empty')) {
    return true
  }
  if (CODEX_SIDEBAR_TABS_RE.test(top)) {
    return true
  }
  if (isCursorInAgentComposer(pane, 'codex')) {
    return false
  }
  return (
    CODEX_COMMAND_CENTER_RE.test(top) ||
    (pane.paneColumns !== undefined && showsOpenCodexMenu({ lines: rows, alternateScreen: true }))
  )
}
