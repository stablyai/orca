import type { RuledScreen } from './screen-input-veto'

// The key row of a Codex menu, question, text entry or pager. `? / esc close` is shortcut help, under a live composer.
const CODEX_MENU_KEY_ROW_RE =
  /(?<!\/ )\besc (?:(?:to )?(?:go back|back|cancel|close|skip)|browse prompts)\b|\benter to submit answer\b/i

// Copying and selecting by keyboard, known by their first keys: narrow screens cut off the Esc.
const CODEX_KEYBOARD_SELECTION_RE = /^\s*(?:\u2191\/\u2193\/j\/k select|arrows|v mark)\b/i

// Transcript browsing, activity focus and mention popups: typed text still reaches the composer above these rows. A mode can follow on the right.
const CODEX_LIVE_COMPOSER_KEY_ROW_RE =
  /^\s*Browsing(?: transcript)? \u00b7|\benter (?:expand|collapse) \u00b7 esc back(?:\s{2,}.*|\s*)$|\benter(?:\/tab)? insert \u00b7 esc close\b|\benter to insert or esc to close\b/i

// The full-screen transcript has the same browsing row but no composer.
const CODEX_TRANSCRIPT_HEADER = '/ T R A N S C R I P T'

/** Whether Codex shows a menu, question or pager in place of its composer; false when the screen does not say. */
export function showsOpenCodexMenu(screen: RuledScreen | null): boolean {
  const rows = screen?.lines.filter((line) => line.trim() !== '') ?? []
  const lastRow = rows.at(-1)
  // A row a side pane shares does not say which half its keys belong to.
  if (
    lastRow === undefined ||
    lastRow.includes('│') ||
    !(CODEX_MENU_KEY_ROW_RE.test(lastRow) || CODEX_KEYBOARD_SELECTION_RE.test(lastRow))
  ) {
    return false
  }
  return (
    !CODEX_LIVE_COMPOSER_KEY_ROW_RE.test(lastRow) ||
    rows[0].trimStart().startsWith(CODEX_TRANSCRIPT_HEADER)
  )
}
