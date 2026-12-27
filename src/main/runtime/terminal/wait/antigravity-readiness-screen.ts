import { resolveTerminalTitlePolicyAgentType } from '../../../../shared/agent-status/title/terminal-title-agent-type'
import {
  isAntigravityComposerRule,
  isAntigravityIdleComposerBody
} from '../../../../shared/terminal/input/antigravity-composer'
import { hasAntigravityInteractiveDialog } from './antigravity-permission-prompt'
import type { RuledScreen } from './screen-input-veto'
import { askingText, type AskWaitText } from './wait-text-questions'

const COMPOSER_CARET_RE = /^>(?:$|\s)/
// Why String.raw: the orcad bundle must stay ASCII, and oxfmt unescapes \uXXXX in regex literals.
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
const ESC_TO_CANCEL_FOOTER_RE = /^esc to cancel(?:$|\s)/i
const IDLE_SHORTCUTS_FOOTER_RE = /^\? for shortcuts/i
const SIGN_IN_SUPERSEDED_RE = new RegExp(
  String.raw`\u2500{8,}|\? for shortcuts|antigravity cli \d|select login method|no authentication methods available|do you trust`,
  'i'
)
const NOT_SIGNED_IN_SPLASH_BANNER = 'you are currently not signed in.'
const SIGNING_IN_TEXT = 'signing in...'
/** Without one of these in the tail, `isAntigravitySigningInTail` is false. */
export const SIGNING_IN_TAIL_LITERALS = [NOT_SIGNED_IN_SPLASH_BANNER, SIGNING_IN_TEXT] as const
const COMPOSER_TAIL_RE = new RegExp(String.raw`\u2500{8,}|\? for shortcuts|antigravity cli \d`, 'i')
const MAX_FOOTER_ROWS = 8
const MAX_WRAPPED_MODE_HINT_ROWS = 5
const MAX_COMPOSER_DRAFT_ROWS = 20
const SIGNING_IN_TAIL_LINES = 3
// agy swaps its composer for this survey after a turn, and the next keys typed answer it (#46285).
const FEEDBACK_SURVEY_TEXT = "how'sthecliexperiencesofar?helpusimprove:[1]good[2]fine[3]bad[0]skip"
// The survey wrapped at 20 columns plus agy's footer and stacked statusLine rows.
const FEEDBACK_SURVEY_SCAN_ROWS = 16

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

/** Tail fallback for `Signing in...` when no caught-up screen model is available. */
export function isAntigravitySigningInTail(tail: string): boolean {
  const normalized = tail.toLowerCase()
  // agy spinner ticks (`\r ⣯ `) overwrite the partial `Signing in...` line in the tail buffer, leaving the banner above it.
  const bannerAt = normalized.lastIndexOf(NOT_SIGNED_IN_SPLASH_BANNER)
  if (
    bannerAt !== -1 &&
    !SIGN_IN_SUPERSEDED_RE.test(normalized.slice(bannerAt + NOT_SIGNED_IN_SPLASH_BANNER.length))
  ) {
    return true
  }
  const signingInAt = normalized.lastIndexOf(SIGNING_IN_TEXT)
  if (signingInAt === -1) {
    return false
  }
  const after = normalized.slice(signingInAt + SIGNING_IN_TEXT.length)
  if (SIGN_IN_SUPERSEDED_RE.test(after)) {
    return false
  }
  const before = normalized.slice(0, signingInAt)
  if (before.includes('not signed in.') || before.includes('antigravity cli')) {
    return true
  }
  return isAntigravitySigningInScreen(normalized.split('\n'))
}

/** True once Antigravity's composer rule or shortcuts footer has appeared in tail output. */
export function hasAntigravityComposerInTail(tail: string): boolean {
  return COMPOSER_TAIL_RE.test(tail)
}

/** Row index of the announcement dismiss line immediately above an idle agy composer, or -1 if none. */
function findAnnouncementLineInRows(rows: readonly string[]): number {
  const start = Math.max(0, rows.length - (MAX_FOOTER_ROWS + MAX_WRAPPED_MODE_HINT_ROWS + 5))
  const rules: number[] = []
  for (let i = start; i < rows.length; i += 1) {
    if (isAntigravityComposerRule(rows[i])) {
      rules.push(i)
    }
  }
  for (let pair = rules.length - 1; pair >= 1; pair -= 1) {
    const top = rules[pair - 1]
    const bottom = rules[pair]
    const innerRows = bottom - top - 1
    // Idle composer has `>` or the mode placeholder: up to 5 wrapped rows at 20 cols, or one `...`-ellipsized row.
    if (innerRows < 1 || !COMPOSER_CARET_RE.test(rows[top + 1])) {
      continue
    }
    if (
      innerRows > MAX_WRAPPED_MODE_HINT_ROWS ||
      rows.length - 1 - bottom > MAX_FOOTER_ROWS ||
      !isAntigravityIdleComposerBody(rows.slice(top + 1, bottom))
    ) {
      return -1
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
  return announcementBlockedReason(
    screenLines,
    askingText(() => tail)
  )
}

function announcementBlockedReason(
  screenLines: readonly string[] | null,
  askTail: AskWaitText
): 'agent-startup-menu-prompt' | null {
  const shown =
    screenLines !== null
      ? hasAntigravityAnnouncementBanner(screenLines)
      : askTail(findAntigravityAnnouncementBannerIndex) !== null
  return shown ? 'agent-startup-menu-prompt' : null
}

/** tui-idle announcement block for a pane that is agy's or unidentified. Why lazy: an unidentified
 *  pane pays the screen read only once its title or tail points at agy, never per streamed chunk. */
export function detectPaneAntigravityAnnouncement(
  agent: 'antigravity' | null,
  title: string | null | undefined,
  readScreen: () => readonly string[] | null,
  askTail: AskWaitText
): 'agent-startup-menu-prompt' | null {
  const identified =
    agent !== null || (!!title && resolveTerminalTitlePolicyAgentType(title) === 'antigravity')
  if (!identified && askTail(findAntigravityAnnouncementBannerIndex) === null) {
    return null
  }
  return announcementBlockedReason(readScreen(), askTail)
}

function findAntigravityComposerBoxBounds(
  rows: readonly string[]
): { top: number; bottom: number } | null {
  if (rows.length < 3 || isAntigravitySigningInScreen(rows)) {
    return null
  }
  const start = Math.max(0, rows.length - (MAX_FOOTER_ROWS + MAX_COMPOSER_DRAFT_ROWS + 10))
  const rules: number[] = []
  for (let i = start; i < rows.length; i += 1) {
    if (isAntigravityComposerRule(rows[i])) {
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
      return null
    }
    return { top, bottom }
  }
  return null
}

/** True when Antigravity's bordered composer box (`─` / `> ...` / `─`) owns the screen without a picker. */
export function hasAntigravityComposerBox(lines: readonly string[]): boolean {
  return findAntigravityComposerBoxBounds(nonBlankTrimmed(lines)) !== null
}

/** True when Antigravity's composer box shows an active turn (`esc to cancel` or a spinner row above it,
 *  matching custom statusLines where the hint row is replaced) and no picker or idle shortcuts footer. */
export function hasAntigravityWorkingComposerBox(lines: readonly string[]): boolean {
  const rows = nonBlankTrimmed(lines)
  const box = findAntigravityComposerBoxBounds(rows)
  if (!box) {
    return false
  }
  const footer = rows.slice(box.bottom + 1)
  if (footer.some((line) => IDLE_SHORTCUTS_FOOTER_RE.test(line))) {
    return false
  }
  return (
    footer.some((line) => ESC_TO_CANCEL_FOOTER_RE.test(line)) ||
    (box.top > 0 && BRAILLE_SPINNER_RE.test(rows[box.top - 1]))
  )
}

/** True while agy's feedback survey owns the bottom rows; a composer below it means quoted text.
 *  Whitespace is dropped so any wrap width matches. */
export function hasAntigravityFeedbackSurvey(lines: readonly string[]): boolean {
  const rows: string[] = []
  for (let i = lines.length - 1; i >= 0 && rows.length < FEEDBACK_SURVEY_SCAN_ROWS; i -= 1) {
    const row = lines[i].trim()
    if (isAntigravityComposerRule(row)) {
      break
    }
    if (row.length > 0) {
      rows.push(row)
    }
  }
  // Why: word wrap never splits `[0]`, so screens without it skip the join over wide rows.
  if (!rows.some((row) => row.includes('[0]'))) {
    return false
  }
  return rows.toReversed().join('').replace(/\s+/g, '').toLowerCase().includes(FEEDBACK_SURVEY_TEXT)
}

/** Screen-level input veto for Antigravity: blocks settling on alt-screen splashes, banners, surveys, or interactive prompts. */
export function isAntigravityScreenInputVeto(screen: RuledScreen): boolean {
  return (
    screen.alternateScreen ||
    isAntigravitySigningInScreen(screen.lines) ||
    hasAntigravityAnnouncementBanner(screen.lines) ||
    hasAntigravityFeedbackSurvey(screen.lines) ||
    hasAntigravityInteractiveDialog(screen.lines)
  )
}

/** True while Antigravity is still on its sign-in splash or emitted startup OSC 7501 idle before its composer mounted (#63212). */
export function isAntigravityProgramSigningIn(args: {
  isAntigravity: boolean
  sessionBoundary: boolean
  currentCommandHasWorked: boolean
  readCaughtUp: () => RuledScreen | null
  readRuled: () => RuledScreen | null
  askText: AskWaitText
}): boolean {
  if (!args.isAntigravity) {
    if (!args.askText(isAntigravitySigningInTail)) {
      return false
    }
    const caughtUp = args.readCaughtUp()
    return caughtUp !== null ? isAntigravitySigningInScreen(caughtUp.lines) : true
  }
  const caughtUp = args.readCaughtUp()
  if (caughtUp !== null) {
    if (isAntigravitySigningInScreen(caughtUp.lines)) {
      return true
    }
    return (
      args.sessionBoundary &&
      !args.currentCommandHasWorked &&
      !hasAntigravityComposerBox(caughtUp.lines)
    )
  }
  const ruled = args.readRuled()
  if (ruled !== null && (ruled.alternateScreen || isAntigravitySigningInScreen(ruled.lines))) {
    return true
  }
  if (args.askText(isAntigravitySigningInTail)) {
    return true
  }
  return (
    args.sessionBoundary &&
    !args.currentCommandHasWorked &&
    !(ruled !== null && hasAntigravityComposerBox(ruled.lines)) &&
    !args.askText(hasAntigravityComposerInTail)
  )
}
