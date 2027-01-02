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
// Claude 2.1.316 menus shown before its first prompt; mid-session pickers share the key row, not these headings.
const CLAUDE_STARTUP_MENU_HEADING_RE =
  /new\s*mcp\s*servers?\s*found|detected\s*a\s*custom\s*api\s*key|running\s*in\s*bypass\s*permissions\s*mode|allow\s*external\s*claude\.md\s*file\s*imports/g
// The multi-server .mcp.json select has its own key row; 2.1.358 uses reject (MCP) and disable (CLAUDE.md).
const CLAUDE_STARTUP_MENU_KEY_ROW_RE =
  /enter\s*to\s*confirm\s*\u00B7\s*esc\s*to\s*(?:cancel|reject|disable)|space\s*to\s*select\s*\u00B7\s*esc\s*to\s*reject\s*all/
// Code Mode's heading is also its status banner, so its option row and own footer stand in (2.1.332).
const CLAUDE_CODE_MODE_OPTION_RE = /yes,\s*turn\s*on\s*code\s*mode/g
const CLAUDE_CODE_MODE_KEY_ROW_RE =
  /enter\s*to\s*confirm\s*\u00B7\s*esc\s*to\s*start\s*without\s*it/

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
  const claudeMenuIndex = lastMatchIndex(normalized, CLAUDE_STARTUP_MENU_HEADING_RE)
  if (
    claudeMenuIndex !== -1 &&
    CLAUDE_STARTUP_MENU_KEY_ROW_RE.test(normalized.slice(claudeMenuIndex))
  ) {
    candidates.push({ reason: 'agent-startup-menu-prompt', index: claudeMenuIndex })
  }
  const codeModeIndex = lastMatchIndex(normalized, CLAUDE_CODE_MODE_OPTION_RE)
  if (codeModeIndex !== -1 && CLAUDE_CODE_MODE_KEY_ROW_RE.test(normalized.slice(codeModeIndex))) {
    candidates.push({ reason: 'agent-startup-menu-prompt', index: codeModeIndex })
  }
  return candidates
}
