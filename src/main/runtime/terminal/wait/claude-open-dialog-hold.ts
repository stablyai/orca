import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { claudeStartupMenuFooterRows } from './startup-dialog-blocked-signals'

// Why a cap: Esc posts no hook, so with no screen to read a dismissed dialog's row can outlive it;
// a draft can be misread or Orca's own.
export const USER_INPUT_HOLD_CAP_MS = 10 * 60_000
// A dialog is painted at the bottom of the screen; older rows are scrollback.
const DIALOG_REGION_LINES = 14
const AGENT_DIALOG_FOOTER_RE = /[Ee]nter to select|Esc to cancel/
const CLAUDE_DIALOG_FOOTER_RE = /[Ee]nter to select|[Ee]sc to cancel/
// The free-text row says "enter to submit"; the end anchor keeps the footer the last painted text.
const CLAUDE_QUESTION_FOOTER_RE = /[Ee]nter to (?:select|submit)\b.*[Ee]sc to cancel$/
// Why String.raw: the orcad bundle must stay ASCII, and the formatter unescapes regex literals.
const CURSORED_OPTION_RE = new RegExp(String.raw`^\s*\u276F \d+\. `)
const OPTION_RE = /^\s+\d+\. /

/** Plan approval has no footer: its cursored option sits directly above or below another one. */
function hasCursoredOptionList(lines: readonly string[]): boolean {
  return lines.some(
    (line, index) =>
      CURSORED_OPTION_RE.test(line) &&
      (OPTION_RE.test(lines[index - 1] ?? '') || OPTION_RE.test(lines[index + 1] ?? ''))
  )
}

/** Claude keeps its rest-glyph title during dialogs without OSC 7501; Esc emits no dismissal hook.
 * A readable screen decides for a row of any age, since a question box waits indefinitely (#64278);
 * only an unreadable one falls back to the capped hook row. Without a deciding hook row, only a
 * Claude pane's full question box holds. */
export function isClaudeDialogHoldingPane(args: {
  row: AgentStatusIpcPayload | null
  respawnedAt: number | undefined
  readScreenLines: () => readonly string[] | null
  readTrustedScreenLines: () => readonly string[] | null
  now?: number
}): boolean {
  const { row } = args
  if (
    row?.agentType === 'claude' &&
    (row.state === 'waiting' || row.state === 'blocked') &&
    row.receivedAt >= (args.respawnedAt ?? -1)
  ) {
    const lines = args.readScreenLines()
    if (lines !== null) {
      return showsClaudeDialog(lines)
    }
    if ((args.now ?? Date.now()) - row.receivedAt <= USER_INPUT_HOLD_CAP_MS) {
      return true
    }
  }
  return showsClaudeQuestion(args.readTrustedScreenLines() ?? [])
}

function dialogRegion(lines: readonly string[]): readonly string[] {
  return lines.filter((line) => line.trim() !== '').slice(-DIALOG_REGION_LINES)
}

/** A narrow pane wraps the footer mid-phrase ("esc to" / "cancel"), so read the last rows as one. */
function joinedFooter(region: readonly string[]): string {
  return region.slice(-3).join(' ').replace(/\s+/g, ' ').trim()
}

export function showsClaudeDialog(lines: readonly string[]): boolean {
  const region = dialogRegion(lines)
  return (
    region.some((line) => CLAUDE_DIALOG_FOOTER_RE.test(line)) ||
    CLAUDE_DIALOG_FOOTER_RE.test(joinedFooter(region)) ||
    claudeStartupMenuFooterRows(region) > 0 ||
    hasCursoredOptionList(region)
  )
}

/** Only the footer of an open dialog, never older rows or a typed list that look like one. */
export function endsInClaudeDialog(lines: readonly string[]): boolean {
  const region = dialogRegion(lines)
  return (
    CLAUDE_DIALOG_FOOTER_RE.test(joinedFooter(region)) || claudeStartupMenuFooterRows(region) > 0
  )
}

/** Without a hook, require both the active option list and the question's keyboard footer. */
export function showsClaudeQuestion(lines: readonly string[]): boolean {
  const region = dialogRegion(lines)
  return (
    CLAUDE_QUESTION_FOOTER_RE.test(joinedFooter(region)) &&
    region.some((line) => CURSORED_OPTION_RE.test(line)) &&
    region.some((line) => OPTION_RE.test(line))
  )
}

export function showsAgentDialog(lines: readonly string[]): boolean {
  const region = dialogRegion(lines)
  return region.some((line) => AGENT_DIALOG_FOOTER_RE.test(line)) || hasCursoredOptionList(region)
}

// Claude's permission dialog: "Claude Code will automatically block this request in 1:59, ...".
const AUTO_BLOCK_COUNTDOWN_RE = /automatically block this request in (\d+):(\d{2})/

/** When the dialog's own auto-block countdown runs out, if the screen shows one. */
export function claudeDialogExpiresAt(
  lines: readonly string[] | null,
  now: number
): string | undefined {
  for (const line of dialogRegion(lines ?? [])) {
    const match = AUTO_BLOCK_COUNTDOWN_RE.exec(line)
    if (match) {
      return new Date(now + (Number(match[1]) * 60 + Number(match[2])) * 1_000).toISOString()
    }
  }
  return undefined
}

// Why String.raw: the orcad bundle must stay ASCII (see CURSORED_OPTION_RE).
const DASHED_RULE_RE = new RegExp(String.raw`^\s*\u254C`)
const BOX_LINE_RE = new RegExp(String.raw`^\s*\u2502 ?`)
const PROCEED_RE = /Do you want to proceed\?/

/** The warning Claude prints under a command it flagged, the paragraph after the command's own
 *  dashed box and before the countdown; null when the dialog has none. */
export function claudeDialogWarning(lines: readonly string[] | null): string | null {
  const region = (lines ?? []).filter((row) => row.trim() !== '').slice(-DIALOG_REGION_LINES * 2)
  const proceed = region.findLastIndex((line) => PROCEED_RE.test(line))
  const rules = region
    .slice(0, Math.max(proceed, 0))
    .flatMap((line, index) => (DASHED_RULE_RE.test(line) ? [index] : []))
  // A warning follows the rule that closes the command's box: the last one. A long command
  // scrolls the rule that opens the box off the screen, so only the closing one may show.
  if (proceed === -1 || rules.length === 0) {
    return null
  }
  const warning = region
    .slice((rules.at(-1) ?? 0) + 1, proceed)
    .filter((line) => BOX_LINE_RE.test(line))
    .map((line) => line.replace(BOX_LINE_RE, '').trim())
    .join(' ')
  return warning || null
}
