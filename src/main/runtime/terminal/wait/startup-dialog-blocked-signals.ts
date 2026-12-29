import type { BlockedTextSignal } from '../../agent-state-rules/agent-state-text-anchors'

// Match rows by their first ·, before provisional startup mistakes it for a chat footer.
// Codex 0.157+ cell-diff painting corrupts heading text; fixed key/update rows survive.
const CODEX_UPDATE_ROW_RE = /available\s*\u00B7\s*\d+\.\d+|enter\s*continue\s*\u00B7\s*esc\s*skip/g
// Why not `esc back`: Codex's mid-session pickers end `enter confirm · esc back`.
const CODEX_HOOKS_REVIEW_KEY_ROW_RE = /enter\s*confirm\s*\u00B7(?!\s*esc\s*back)/g
// Why both verbs: the retired-model notice says `continue`, the new-model announcement `confirm`.
const CODEX_MODEL_MIGRATION_KEY_ROW_RE = /enter\/esc\s*(?:continue|confirm)\s*\u00B7/g
// Mistral Vibe 3.x update menu; narrow panes cut "is available", so match only its start.
const VIBE_UPDATE_HEADING_RE = /new\s*vibe\s*release/g
const VIBE_UPDATE_NOW_RE = /update\s*now/
// Why the key row: a reply quoting the menu's wording must not read as the menu.
const VIBE_UPDATE_KEY_ROW_RE = /\u2190\u2192\s*navigate/
// Why the composer (`>` under its rule): every first main frame paints it, only once the menu is answered.
const VIBE_COMPOSER_RE = /\u2500\s*>/
// Codex's menu for a folder marked untrusted; its heading wraps, so match the first two choices.
const CODEX_RESTRICTED_FOLDER_MENU_RE = /1\.\s?open\s?(?:restricted|existing\s?task)[\s\u203a]*2\./g
const words = (phrase: string) => phrase.replaceAll(' ', '\\s*')
const ESC = 'enter to confirm \\u00B7 esc to '
// Claude startup menus (2.1.316-2.1.358): [heading, narrowOption, keyRow, choices].
// Leading `^` on heading scopes it to the card heading when wait rules match narrowOption instead.
const CLAUDE_MENU_SPECS: readonly [string, string | null, string, number?][] = [
  ['new mcp server found', 'use this mcp server', `${ESC}(?:cancel|reject)`, 3],
  ['new mcp servers found', 'enable selected', 'space to select \\u00B7 esc to reject all'],
  ['detected a custom api key', null, `${ESC}cancel`, 2],
  ['running in bypass permissions mode', null, `${ESC}cancel`, 2],
  [
    'allow external claude\\.md file imports',
    'yes, allow external imports',
    `${ESC}(?:cancel|disable)`,
    2
  ],
  ['^code mode \\(experimental\\)', 'yes, turn on code mode', `${ESC}start without it`, 2],
  ['^adding a new directory:', 'no, start without it[\\s\\u276f]+yes, add it', `${ESC}exit`, 2]
]

export const CLAUDE_STARTUP_MENUS = CLAUDE_MENU_SPECS.map(([heading, option, keyRow, choices]) => ({
  heading: new RegExp(words(heading)),
  anchor: new RegExp(
    words(heading.startsWith('^') ? option! : option ? `${heading}|${option}` : heading),
    'g'
  ),
  // Require the key row on its own final row(s) so inline prose and answered scrollback never block.
  keyRow: new RegExp(`\\n[ \\t]*${words(keyRow)}\\s*$`),
  choices
}))
const CLAUDE_STARTUP_MENU_FOOTER_RE = new RegExp(
  `^(?:${CLAUDE_MENU_SPECS.map(([, , keyRow]) => words(keyRow)).join('|')})$`,
  'i'
)

/** Trailing non-blank rows forming a Claude startup menu key row (1, 2 if wrapped, or 0). */
export function claudeStartupMenuFooterRows(paintedLines: readonly string[]): 0 | 1 | 2 {
  const last = paintedLines.at(-1)?.trim()
  const prev = paintedLines.at(-2)?.trim()
  if (last && CLAUDE_STARTUP_MENU_FOOTER_RE.test(last)) {
    return 1
  }
  return last && prev && CLAUDE_STARTUP_MENU_FOOTER_RE.test(`${prev} ${last}`) ? 2 : 0
}

function lastMatchIndex(text: string, row: RegExp): number {
  let index = -1
  for (const match of text.matchAll(row)) {
    index = match.index
  }
  return index
}

function sliceFromMatch(text: string, row: RegExp): string {
  const index = text.search(row)
  return index === -1 ? '' : text.slice(index)
}

// Use the last match because answered dialogs persist in text; include pre-0.157 Press enter wording.
function findDialogIndex(
  normalized: string,
  legacyHeading: string,
  legacyKeys: string,
  row: RegExp
): number {
  const rowIndex = lastMatchIndex(normalized, row)
  const headingIndex = normalized.lastIndexOf(legacyHeading)
  const legacyIndex =
    headingIndex !== -1 && normalized.includes(legacyKeys, headingIndex) ? headingIndex : -1
  return Math.max(rowIndex, legacyIndex)
}

// Startup dialogs own Enter before chat exists; submitting a brief could accept Update now instead.
export function findStartupDialogBlockedSignals(normalized: string): BlockedTextSignal[] {
  const candidates: BlockedTextSignal[] = []
  const updateIndex = findDialogIndex(
    normalized,
    'update available',
    'press enter to continue',
    CODEX_UPDATE_ROW_RE
  )
  if (updateIndex !== -1) {
    candidates.push({ reason: 'agent-update-prompt', index: updateIndex })
  }
  // Vibe's ratatui diff skips blank cells, so tail text loses spaces; VIBE_ENABLE_UPDATE_CHECKS cannot skip this menu.
  const vibeUpdateIndex = lastMatchIndex(normalized, VIBE_UPDATE_HEADING_RE)
  if (vibeUpdateIndex !== -1) {
    const options = sliceFromMatch(normalized.slice(vibeUpdateIndex), VIBE_UPDATE_NOW_RE)
    const fromKeyRow = sliceFromMatch(options, VIBE_UPDATE_KEY_ROW_RE)
    if (fromKeyRow !== '' && !VIBE_COMPOSER_RE.test(fromKeyRow)) {
      candidates.push({
        reason: 'agent-update-prompt',
        index: vibeUpdateIndex,
        alternateScreenOnly: true
      })
    }
  }
  const cwdIndex = normalized.lastIndexOf('choose working directory to')
  if (cwdIndex !== -1 && normalized.includes('press enter to continue', cwdIndex)) {
    candidates.push({ reason: 'agent-cwd-prompt', index: cwdIndex })
  }
  const modelMigrationIndex = findDialogIndex(
    normalized,
    'codex just got an upgrade',
    'press enter to continue',
    CODEX_MODEL_MIGRATION_KEY_ROW_RE
  )
  if (modelMigrationIndex !== -1) {
    candidates.push({ reason: 'codex-model-migration-prompt', index: modelMigrationIndex })
  }
  const hooksIndex = findDialogIndex(
    normalized,
    'hooks need review',
    'press enter to confirm',
    CODEX_HOOKS_REVIEW_KEY_ROW_RE
  )
  if (hooksIndex !== -1) {
    // Hooks-review wording is agent-neutral; this matcher never establishes agent identity.
    candidates.push({ reason: 'agent-hooks-review-prompt', index: hooksIndex })
  }
  const restrictedFolderIndex = lastMatchIndex(normalized, CODEX_RESTRICTED_FOLDER_MENU_RE)
  if (restrictedFolderIndex !== -1) {
    candidates.push({ reason: 'agent-trust-workspace', index: restrictedFolderIndex })
  }
  for (const { anchor, keyRow } of CLAUDE_STARTUP_MENUS) {
    const index = lastMatchIndex(normalized, anchor)
    if (index !== -1 && keyRow.test(normalized.slice(index))) {
      candidates.push({ reason: 'agent-startup-menu-prompt', index })
    }
  }
  return candidates
}
