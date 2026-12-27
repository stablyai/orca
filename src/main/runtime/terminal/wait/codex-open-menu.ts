import type { RuledScreen } from './screen-input-veto'

// The key row that ends each Codex menu, question, text entry and pager. `? / esc close` is shortcut help, under a live composer.
const CODEX_MENU_KEY_ROW_RE =
  /(?<!\/ )\besc (?:(?:to )?(?:go back|back|cancel|close|skip)|browse prompts)\b|\benter to submit answer\b/i

/** Whether Codex shows a menu, question or pager in place of its composer; false when the screen does not say. */
export function showsOpenCodexMenu(screen: RuledScreen | null): boolean {
  const lastRow = screen?.lines.findLast((line) => line.trim() !== '')
  // A row a side pane shares does not say which half its keys belong to.
  return lastRow !== undefined && !lastRow.includes('│') && CODEX_MENU_KEY_ROW_RE.test(lastRow)
}
