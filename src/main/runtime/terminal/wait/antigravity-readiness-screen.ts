import { resolveTerminalTitlePolicyAgentType } from '../../../../shared/agent-status/title/terminal-title-agent-type'
import { hasAntigravityPermissionDialog } from './antigravity-permission-prompt'
import type { RuledScreen } from './screen-input-veto'

// Why String.raw: the orcad bundle must stay ASCII, and oxfmt unescapes \uXXXX in regex literals.
const COMPOSER_RULE_RE = new RegExp(String.raw`^\u2500{8,}$`)
const IDLE_CARET_RE = /^>$|^>\s+[a-z][a-z-]*\s+mode:\s/i
const MODE_HINT_CARET_RE =
  /^>\s+(?:auto|accept-edits|plan|request-review|ask|best-of-n)\s+mode:(?:\s|$)/i
const SPLIT_REQUEST_REVIEW_CARET_RE = /^>\s+request-review(?:\s+mode?)?$/i
const CYCLE_HINT_SUFFIX_RE = /\(shift\+tab to cycle\)$/i
const COMPOSER_CARET_RE = /^>(?:$|\s)/
const BRAILLE_SPINNER_RE = new RegExp(String.raw`^[\u2800-\u28ff]`)
const SIGNING_IN_LINE_RE = new RegExp(String.raw`^(?:[\u2800-\u28ff]\s*)?signing in\.\.\.$`, 'i')
// agy 1.4.x-1.5.x renders announcement cards with a left bar (`┃ esc to dismiss`); also match light/double/ASCII variants.
const ANNOUNCEMENT_DISMISS_LINE_RE = new RegExp(
  String.raw`^(?:[\u2503\u2502\u2551|]\s*)?(?:press\s+)?(?:enter\/)?esc to dismiss(?:\s*[\u2503\u2502\u2551|])?$`,
  'i'
)
const BOX_BOTTOM_BORDER_RE = new RegExp(
  String.raw`^[\u2570\u2514\u2500\u256f\u2518\u255a\u2550\u255d]+$`
)
const PICKER_FOOTER_RE = new RegExp(
  String.raw`\u2191\/\u2193|enter\s+(?:select|confirm)|tab\s+complete`,
  'i'
)
const NON_IDLE_FOOTER_RE = new RegExp(
  String.raw`esc to cancel|\u2191\/\u2193|enter\s+(?:select|confirm)|tab\s+complete`,
  'i'
)
const SIGN_IN_SUPERSEDED_RE = new RegExp(
  String.raw`\u2500{8,}|\? for shortcuts|select login method|no authentication methods available|do you trust`,
  'i'
)
const MAX_FOOTER_ROWS = 8
const MAX_WRAPPED_MODE_HINT_ROWS = 5
const MAX_COMPOSER_DRAFT_ROWS = 20
const SIGNING_IN_TAIL_LINES = 3

function nonBlankTrimmed(lines: readonly string[]): string[] {
  const result: string[] = []
  for (const line of lines) {
    const trimmed = line.trim()
    if (trimmed.length > 0) {
      result.push(trimmed)
    }
  }
  return result
}

/** True while agy's sign-in splash (`Signing in...`) owns the visible screen with no composer or login menu below it. */
export function isAntigravitySigningInScreen(lines: readonly string[]): boolean {
  const rows = nonBlankTrimmed(lines)
  if (rows.length === 0) {
    return false
  }
  const scanStart = Math.max(0, rows.length - SIGNING_IN_TAIL_LINES)
  for (let i = rows.length - 1; i >= scanStart; i -= 1) {
    const row = rows[i]
    if (SIGN_IN_SUPERSEDED_RE.test(row)) {
      return false
    }
    if (SIGNING_IN_LINE_RE.test(row)) {
      return true
    }
  }
  return false
}

/** Tail fallback for `Signing in...` when no trusted screen model is available. */
export function isAntigravitySigningInTail(tail: string): boolean {
  const normalized = tail.toLowerCase()
  const signingInAt = normalized.lastIndexOf('signing in...')
  if (signingInAt === -1) {
    return false
  }
  const after = normalized.slice(signingInAt + 'signing in...'.length)
  if (SIGN_IN_SUPERSEDED_RE.test(after)) {
    return false
  }
  const before = normalized.slice(0, signingInAt)
  if (before.includes('not signed in.') || before.includes('antigravity cli')) {
    return true
  }
  return isAntigravitySigningInScreen(normalized.split('\n'))
}

function hasWrappedModeHintPrefix(first: string, second: string): boolean {
  if (MODE_HINT_CARET_RE.test(first)) {
    return true
  }
  return (
    SPLIT_REQUEST_REVIEW_CARET_RE.test(first) &&
    (MODE_HINT_CARET_RE.test(`${first} ${second}`) || MODE_HINT_CARET_RE.test(`${first}${second}`))
  )
}

function hasWrappedModeHintSuffix(prev: string, last: string): boolean {
  return (
    CYCLE_HINT_SUFFIX_RE.test(last) ||
    CYCLE_HINT_SUFFIX_RE.test(`${prev} ${last}`) ||
    CYCLE_HINT_SUFFIX_RE.test(`${prev}${last}`)
  )
}

/** Row index of the announcement dismiss line immediately above an idle agy composer, or -1 if none. */
function findAnnouncementLineInRows(rows: readonly string[]): number {
  const start = Math.max(0, rows.length - (MAX_FOOTER_ROWS + MAX_WRAPPED_MODE_HINT_ROWS + 5))
  const rules: number[] = []
  for (let i = start; i < rows.length; i += 1) {
    if (COMPOSER_RULE_RE.test(rows[i])) {
      rules.push(i)
    }
  }
  for (let pair = rules.length - 1; pair >= 1; pair -= 1) {
    const top = rules[pair - 1]
    const bottom = rules[pair]
    const innerRows = bottom - top - 1
    // Idle composer has `>` or `> <mode> mode: ... (shift+tab to cycle)` (up to 5 wrapped rows at 20 cols).
    if (
      innerRows < 1 ||
      innerRows > MAX_WRAPPED_MODE_HINT_ROWS ||
      rows.length - 1 - bottom > MAX_FOOTER_ROWS
    ) {
      continue
    }
    const isIdleComposer =
      innerRows === 1
        ? IDLE_CARET_RE.test(rows[top + 1])
        : hasWrappedModeHintPrefix(rows[top + 1], rows[top + 2]) &&
          hasWrappedModeHintSuffix(rows[bottom - 2], rows[bottom - 1]) &&
          rows.slice(top + 2, bottom).every((line) => !COMPOSER_CARET_RE.test(line))
    if (!isIdleComposer) {
      continue
    }
    if (
      rows
        .slice(bottom + 1)
        .some((line) => NON_IDLE_FOOTER_RE.test(line) || BRAILLE_SPINNER_RE.test(line))
    ) {
      return -1
    }
    if (top === 0) {
      return -1
    }
    const candidate = BOX_BOTTOM_BORDER_RE.test(rows[top - 1]) ? top - 2 : top - 1
    if (candidate >= 0 && ANNOUNCEMENT_DISMISS_LINE_RE.test(rows[candidate])) {
      return candidate
    }
    return -1
  }
  return -1
}

/** True when an idle Antigravity composer has a dismissible announcement card (`┃ esc to dismiss`) sitting directly above it. */
export function hasAntigravityAnnouncementBanner(lines: readonly string[]): boolean {
  return findAnnouncementLineInRows(nonBlankTrimmed(lines)) !== -1
}

/** Character offset of a live Antigravity announcement banner in a lowercased tail, or null when absent or superseded. */
export function findAntigravityAnnouncementBannerIndex(normalizedTail: string): number | null {
  if (!normalizedTail.includes('esc to dismiss')) {
    return null
  }
  const rows: string[] = []
  const offsets: number[] = []
  let cursor = 0
  while (cursor <= normalizedTail.length) {
    const nl = normalizedTail.indexOf('\n', cursor)
    const end = nl === -1 ? normalizedTail.length : nl
    const raw = normalizedTail.slice(cursor, end)
    const trimmed = raw.trim()
    if (trimmed.length > 0) {
      rows.push(trimmed)
      offsets.push(cursor + raw.indexOf(trimmed))
    }
    if (nl === -1) {
      break
    }
    cursor = nl + 1
  }
  const rowIndex = findAnnouncementLineInRows(rows)
  return rowIndex === -1 ? null : offsets[rowIndex]
}

/** Readiness-only block for agy's dismissible announcement card; never a permission/approval prompt. */
export function detectAntigravityAnnouncementBlockedReason(
  screenLines: readonly string[] | null,
  tail: string
): 'agent-startup-menu-prompt' | null {
  const shown =
    screenLines !== null
      ? hasAntigravityAnnouncementBanner(screenLines)
      : findAntigravityAnnouncementBannerIndex(tail.toLowerCase()) !== null
  return shown ? 'agent-startup-menu-prompt' : null
}

/** tui-idle announcement block for a pane that is agy's or unidentified. Why lazy: an unidentified
 *  pane pays the screen read only once its title or tail points at agy, never per streamed chunk. */
export function detectPaneAntigravityAnnouncement(
  agent: 'antigravity' | null,
  title: string | null | undefined,
  readScreen: () => readonly string[] | null,
  tail: string
): 'agent-startup-menu-prompt' | null {
  const identified =
    agent !== null || (!!title && resolveTerminalTitlePolicyAgentType(title) === 'antigravity')
  if (!identified && findAntigravityAnnouncementBannerIndex(tail.toLowerCase()) === null) {
    return null
  }
  return detectAntigravityAnnouncementBlockedReason(readScreen(), tail)
}

/** True when Antigravity's bordered composer box (`─` / `> ...` / `─`) owns the screen without a picker. */
export function hasAntigravityComposerBox(lines: readonly string[]): boolean {
  const rows = nonBlankTrimmed(lines)
  if (rows.length < 3 || isAntigravitySigningInScreen(rows)) {
    return false
  }
  const start = Math.max(0, rows.length - (MAX_FOOTER_ROWS + MAX_COMPOSER_DRAFT_ROWS + 10))
  const rules: number[] = []
  for (let i = start; i < rows.length; i += 1) {
    if (COMPOSER_RULE_RE.test(rows[i])) {
      rules.push(i)
    }
  }
  for (let pair = rules.length - 1; pair >= 1; pair -= 1) {
    const top = rules[pair - 1]
    const bottom = rules[pair]
    const innerRows = bottom - top - 1
    if (innerRows < 1 || innerRows > MAX_COMPOSER_DRAFT_ROWS) {
      continue
    }
    if (rows.length - 1 - bottom > MAX_FOOTER_ROWS + 8) {
      break
    }
    if (!COMPOSER_CARET_RE.test(rows[top + 1])) {
      continue
    }
    if (rows.slice(bottom + 1).some((line) => PICKER_FOOTER_RE.test(line))) {
      return false
    }
    return true
  }
  return false
}

/** Screen-level input veto for Antigravity: blocks settling during sign-in, banners, or permission prompts. */
export function isAntigravityScreenInputVeto(screen: RuledScreen): boolean {
  return (
    isAntigravitySigningInScreen(screen.lines) ||
    hasAntigravityAnnouncementBanner(screen.lines) ||
    hasAntigravityPermissionDialog(screen.lines)
  )
}
