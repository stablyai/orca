import {
  COMPOSER_FRAME_LINE,
  CODEX_FOOTER_LINE
} from '../../../../shared/terminal/input/terminal-composer-draft'
import { isStockPlaceholder } from '../../../../shared/terminal/input/terminal-composer-stock-placeholder'
import { showsAgentDialog } from '../wait/claude-open-dialog-hold'

type Input = 'empty' | 'draft' | 'unknown' | 'later-page'

const CODEX_QUESTION = /enter to submit (?:answer|all)/i
const CODEX_APPROVAL = /press enter to confirm or esc to cancel/i
const CLAUDE_QUESTION = /^Ask(?: · | {2,}.+ +Submit$)/
const CLAUDE_APPROVAL = /Do you want to (?:proceed|create .+?)\?/i
const OPTION = /^[\u276f\u203a]\s+\d+\. /
const FREE_ANSWER = /^(?:\u276f\s+)?\d+\. (?:\[ \] )?Type something(?: else)?\.?$/

const PENDING_INPUT =
  /^(?:• Queued follow-up inputs|draft stashed|⚠ Pre-filled prompt|Press up to edit queued messages)/i
const APPROVAL_CHOICES = [
  /^Yes, and always allow access to .+ from this project$/,
  /^Yes, and switch to auto mode · auto mode handles these prompts for you$/,
  /^Yes, and switch to accept edits \(auto-approve file edits and common file commands\) for this session(?:; Yes, and always allow access to .+ for this session)? \(shift\+tab\)$/
]

function permissionRows(rows: string[]) {
  return rows
    .join(' ')
    .split(/(?:❯ |› )?\d+\. /)
    .slice(1)
    .map((option) => option.trim())
}

function dialog(rows: string[]): Input | null {
  const footer = rows.slice(-4).join(' ')
  const selected = rows.findLastIndex((row) => OPTION.test(row))
  if (CODEX_QUESTION.test(footer)) {
    const header = rows.findLast((row) => /^Question \d+\//.test(row))
    const counts = header?.match(/^Question \d+\/(\d+) \((\d+) unanswer/)
    if (
      !counts ||
      counts[1] !== counts[2] ||
      selected === -1 ||
      !/tab to add notes/i.test(footer)
    ) {
      return 'draft'
    }
    return header?.startsWith('Question 1/') ? 'empty' : 'later-page'
  }
  if (CODEX_APPROVAL.test(footer)) {
    const first = rows.findLastIndex((row) => /^(?:› )?1\. Yes, proceed/.test(row))
    const choices = permissionRows(rows.slice(first))
    return choices[0] === 'Yes, proceed (y)' &&
      choices.at(-1) ===
        'No, and tell Codex what to do differently (esc) Press enter to confirm or esc to cancel' &&
      choices.slice(1, -1).every((choice) => /^Yes, and don't ask again .+ \(p\)$/.test(choice))
      ? 'empty'
      : 'draft'
  }
  if (selected === -1) {
    return null
  }
  const start = rows.findLastIndex((row) => COMPOSER_FRAME_LINE.test(row))
  if (selected < start) {
    return null
  }
  const body = rows.slice(start + 1)
  if (body.some((row) => CLAUDE_QUESTION.test(row))) {
    return CLAUDE_QUESTION.test(body[0]!) &&
      body.some((row) => FREE_ANSWER.test(row)) &&
      !/enter to submit|\d+\s*\/\s*\d+|[✓✔☑]/i.test(body.join(' '))
      ? 'empty'
      : 'draft'
  }
  if (CLAUDE_APPROVAL.test(body.join(' '))) {
    const options = permissionRows(
      body.slice(body.findIndex((line) => CLAUDE_APPROVAL.test(line)) + 1)
    )
    return options[0] === 'Yes' &&
      options.at(-1) === 'No tab to amend · esc to cancel' &&
      options.slice(1, -1).every((option) => APPROVAL_CHOICES.some((choice) => choice.test(option)))
      ? 'empty'
      : 'draft'
  }
  return null
}

export function showsMoveDialog(lines: readonly string[]) {
  return showsAgentDialog(lines) || dialog(visibleRows(lines)) !== null
}

function visibleRows(lines: readonly string[]) {
  return lines.map((line) => line.trim()).filter(Boolean)
}

/** Projected snapshots may omit the cursor, including on an unfocused alternate screen. */
export function moveScreenInput(lines: readonly string[], agent: string | null): Input {
  const rows = visibleRows(lines)
  if (rows.some((row) => PENDING_INPUT.test(row))) {
    return 'draft'
  }
  const hold = dialog(rows)
  if (hold) {
    return hold
  }
  if (agent === 'claude') {
    const bottom = rows.findLastIndex((row) => COMPOSER_FRAME_LINE.test(row))
    const top = rows.slice(0, bottom).findLastIndex((row) => COMPOSER_FRAME_LINE.test(row))
    if (
      top !== -1 &&
      bottom !== -1 &&
      rows[top + 1]?.startsWith('❯') &&
      rows.length - bottom <= 6
    ) {
      return bottom === top + 2 && rows[top + 1] === '❯' ? 'empty' : 'draft'
    }
  }
  if (agent === 'codex') {
    const prompt = rows.findLastIndex((row) => row.startsWith('›'))
    const status = rows.findLastIndex((row) => CODEX_FOOTER_LINE.test(row))
    if (prompt !== -1 && status > prompt && rows.length - status <= 6) {
      const text = rows.slice(prompt, status).join(' ').slice(1).trim()
      return !text || isStockPlaceholder(text, []) ? 'empty' : 'draft'
    }
  }
  return 'unknown'
}
