import {
  COMPOSER_FRAME_LINE,
  CODEX_FOOTER_LINE
} from '../../../../shared/terminal/input/terminal-composer-draft'
import { isStockPlaceholder } from '../../../../shared/terminal/input/terminal-composer-stock-placeholder'
import { showsAgentDialog } from '../wait/claude-open-dialog-hold'

type Input = 'empty' | 'draft' | 'unknown'

const CODEX_QUESTION = /enter to submit answer/i
const CODEX_APPROVAL = /press enter to confirm or esc to cancel/i
const CLAUDE_QUESTION = /^Ask · /
const CLAUDE_APPROVAL = /Do you want to proceed\?/i
const OPTION = /^[\u276f\u203a]\s+\d+\. /
const FREE_ANSWER = /^(?:\u276f\s+)?\d+\. Type something(?: else)?\.?$/

function dialog(rows: string[]): Input | null {
  const footer = rows.slice(-4).join(' ')
  const selected = rows.findLastIndex((row) => OPTION.test(row))
  if (CODEX_QUESTION.test(footer)) {
    const question = rows.findLast((row) => /^Question \d+\//.test(row))
    return question?.startsWith('Question 1/1 ') &&
      selected !== -1 &&
      /tab to add notes/i.test(footer)
      ? 'empty'
      : 'draft'
  }
  if (CODEX_APPROVAL.test(footer)) {
    return selected !== -1 && /^\u203a 1\. Yes, proceed \(y\)$/.test(rows[selected]!)
      ? 'empty'
      : 'unknown'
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
    // A partly answered multi-question form has a progress header or completed tabs.
    return body[0]?.match(/^Ask · [^·✓✔☑]+$/) &&
      body.some((row) => FREE_ANSWER.test(row)) &&
      !/enter to submit|\d+\s*\/\s*\d+|[✓✔☑]/i.test(body.join(' '))
      ? 'empty'
      : 'draft'
  }
  if (CLAUDE_APPROVAL.test(body.join(' '))) {
    return /^\u276f 1\. Yes$/.test(rows[selected]!) && /tab to amend/i.test(footer)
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
