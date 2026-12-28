import { agentSessionPromptQuestions } from '../../shared/agent-session/requests/prompts/agent-session-question-answer'
import {
  isNewerApprovalSubject,
  isPlanApprovalSubject,
  isUrlApprovalSubject
} from '../../shared/agent-session/requests/prompts/agent-session-approval-subject'
import type { AgentJournalApprovalItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { StructuredPromptItem } from '../../shared/agent-session/view/structured-agent-session-message-projection'
import type { ChatAttachTarget } from './chat-attach-status'
import {
  ANSI,
  sanitizeTerminalText,
  sliceTailToDisplayWidth,
  visibleLength
} from './chat-attach-ansi'

export function formatAttachHeader(target: ChatAttachTarget): string {
  const safe = (v: string) => sanitizeTerminalText(v, true)
  const bits = [
    target.agent ? safe(target.agent) : 'chat',
    target.repo && target.workspace
      ? `${safe(target.repo)} › ${safe(target.workspace)}`
      : target.workspace
        ? safe(target.workspace)
        : null,
    target.title ? `"${safe(target.title)}"` : null,
    target.isOpen ? null : 'at rest — send a message to wake'
  ].filter(Boolean)
  return (
    `${ANSI.bold}Attached:${ANSI.reset} ${bits.join(' · ')}\n` +
    `${ANSI.dim}Enter send · /now <msg> or Alt+Enter steer · Ctrl+J newline · Ctrl+C stop · Ctrl+D detach${ANSI.reset}\n`
  )
}

/** Unknown newer-host approval subjects only permit cancel/reject options in this CLI build. */
export function selectableApprovalOptions(
  body: AgentJournalApprovalItem
): AgentJournalApprovalItem['options'] {
  if (!isNewerApprovalSubject(body.subject)) {
    return body.options
  }
  return body.options.filter(
    (opt) => opt.intent === 'reject_once' || opt.intent === 'reject_always'
  )
}

export type PromptUiState = {
  itemId: string
  questionIndex: number
  selectedIndex: number
  multiSelected: Set<string>
  inputMode: 'none' | 'decline-feedback' | 'other-text'
  inputText: string
}

const oneLine = (text: string): string =>
  sanitizeTerminalText(text, true).replace(/\s+/g, ' ').trim()

function fullDimLines(text: string, indent = '  '): string[] {
  return sanitizeTerminalText(text)
    .split('\n')
    .map((line) => `${indent}${ANSI.dim}${line}${ANSI.reset}`)
}

function isRedundantPlanDetail(planText: string, detail: string): boolean {
  const cleanDetail = detail.replace(/…$/, '').trim()
  return cleanDetail.length === 0 || planText.trim().startsWith(cleanDetail)
}

function appendLines(dest: string[], src: readonly string[]): void {
  for (const line of src) {
    dest.push(line)
  }
}

/** Formats full, untruncated prompt context once for terminal scrollback. */
export function formatPromptContextLines(
  prompt: StructuredPromptItem,
  questionIndex: number
): string[] {
  const lines: string[] = ['', `${ANSI.yellow}${'─'.repeat(40)}${ANSI.reset}`]
  if (prompt.body.kind === 'approval') {
    const b = prompt.body
    lines.push(`${ANSI.bold}${ANSI.yellow}⚠ Approval required:${ANSI.reset} ${oneLine(b.title)}`)
    if (b.description) {
      appendLines(lines, fullDimLines(b.description))
    }
    if (b.decisionReason) {
      appendLines(lines, fullDimLines(b.decisionReason))
    }
    let renderedPlanText: string | null = null
    if (isNewerApprovalSubject(b.subject)) {
      lines.push(
        `  ${ANSI.yellow}(This approval type requires a newer Orca CLI — cancel only here, or respond in Orca Desktop/Mobile.)${ANSI.reset}`
      )
    } else if (isUrlApprovalSubject(b.subject)) {
      lines.push(
        `  ${ANSI.cyan}url: ${oneLine(b.subject.url)}${ANSI.reset}`,
        `  ${ANSI.dim}(Open this link in Orca Desktop or Mobile to sign in.)${ANSI.reset}`
      )
    } else if (isPlanApprovalSubject(b.subject)) {
      if (b.subject.filePath) {
        lines.push(`  ${ANSI.dim}plan: ${oneLine(b.subject.filePath)}${ANSI.reset}`)
      }
      if (b.subject.text) {
        renderedPlanText = b.subject.text
        appendLines(lines, fullDimLines(b.subject.text))
      }
    }
    if (b.blockedPath) {
      lines.push(`  ${ANSI.dim}path: ${oneLine(b.blockedPath)}${ANSI.reset}`)
    }
    if (b.detail && !(renderedPlanText && isRedundantPlanDetail(renderedPlanText, b.detail))) {
      appendLines(lines, fullDimLines(b.detail))
    }
    selectableApprovalOptions(b).forEach((opt, i) => {
      const desc = opt.description ? ` ${ANSI.dim}— ${oneLine(opt.description)}${ANSI.reset}` : ''
      lines.push(`  [${i + 1}] ${oneLine(opt.label)}${desc}`)
    })
    return lines
  }

  const questions = agentSessionPromptQuestions(prompt.body)
  const q = questions[Math.min(questionIndex, questions.length - 1)]
  if (!q) {
    return []
  }
  const step = questions.length > 1 ? ` (${questionIndex + 1}/${questions.length})` : ''
  lines.push(`${ANSI.bold}${ANSI.cyan}? Question${step}:${ANSI.reset} ${oneLine(q.question)}`)
  const numbered = !q.multiSelect && q.options.length <= 9
  q.options.forEach((opt, i) => {
    const mark = q.multiSelect ? '[ ]' : numbered ? `[${i + 1}]` : '·'
    const desc = opt.description ? ` ${ANSI.dim}— ${oneLine(opt.description)}${ANSI.reset}` : ''
    lines.push(`  ${mark} ${oneLine(opt.label)}${desc}`)
    if (opt.preview) {
      appendLines(lines, fullDimLines(opt.preview, '      '))
    }
  })
  return lines
}

function formatBoundedInputLine(raw: string, cols: number): string {
  const clean = sanitizeTerminalText(raw.replace(/\n/g, ' ↵ '), true)
  const budget = Math.max(8, cols - 6)
  const shown =
    visibleLength(clean) > budget ? `…${sliceTailToDisplayWidth(clean, budget - 1)}` : clean
  return `  ${ANSI.bold}›${ANSI.reset} ${shown}█`
}

/** Compact 2-line interactive prompt bar for the live footer (details live in scrollback). */
export function formatPromptActionBarLines(
  prompt: StructuredPromptItem,
  ui: PromptUiState,
  cols: number
): string[] {
  if (prompt.body.kind === 'approval') {
    const opts = selectableApprovalOptions(prompt.body)
    if (ui.inputMode === 'decline-feedback') {
      return [
        `  ${ANSI.yellow}Reason (Enter send · Esc cancel):${ANSI.reset}`,
        formatBoundedInputLine(ui.inputText, cols)
      ]
    }
    const sel = opts[ui.selectedIndex]
    const head = sel
      ? `  ${ANSI.yellow}⚠${ANSI.reset} ${ANSI.cyan}›${ANSI.reset} [${ui.selectedIndex + 1}/${opts.length}] ${ANSI.bold}${oneLine(sel.label)}${ANSI.reset}`
      : `  ${ANSI.yellow}⚠ Approval requires a newer CLI — cancel only${ANSI.reset}`
    const hint =
      opts.length > 0
        ? `  ${ANSI.dim}1-${opts.length} or ↑/↓ + Enter · Ctrl+C cancel${ANSI.reset}`
        : `  ${ANSI.dim}Esc or Ctrl+C to cancel${ANSI.reset}`
    return [head, hint]
  }

  const questions = agentSessionPromptQuestions(prompt.body)
  const q = questions[Math.min(ui.questionIndex, questions.length - 1)]
  if (!q) {
    return []
  }
  if (ui.inputMode === 'other-text') {
    const label = q.options.length === 0 ? 'Answer' : 'Other answer'
    const nl = q.freeTextInput?.multiline ? 'Ctrl+J newline · ' : ''
    return [
      `  ${ANSI.cyan}${label} (Enter send · ${nl}Esc cancel):${ANSI.reset}`,
      formatBoundedInputLine(ui.inputText, cols)
    ]
  }
  const sel = q.options[ui.selectedIndex]
  const mark =
    sel && q.multiSelect
      ? ui.multiSelected.has(sel.id)
        ? '[x]'
        : '[ ]'
      : `[${ui.selectedIndex + 1}/${q.options.length}]`
  const head = sel
    ? `  ${ANSI.cyan}? ›${ANSI.reset} ${mark} ${ANSI.bold}${oneLine(sel.label)}${ANSI.reset}`
    : `  ${ANSI.cyan}?${ANSI.reset} ${oneLine(q.question)}`
  const allowsFreeText = Boolean(q.freeTextQuestionId || q.freeTextInput)
  const hints = [
    ...(q.options.length > 0
      ? [
          q.multiSelect
            ? 'Space toggle · Enter confirm'
            : q.options.length <= 9
              ? `1-${q.options.length} or ↑/↓ + Enter`
              : '↑/↓ + Enter'
        ]
      : []),
    ...(allowsFreeText ? [q.options.length === 0 ? 'o/Enter edit' : 'o other'] : []),
    ...(q.skippable
      ? [ui.questionIndex + 1 >= questions.length ? 's skip (submits)' : 's skip']
      : [])
  ]
  return [head, `  ${ANSI.dim}${hints.join(' · ')}${ANSI.reset}`]
}

export function buildAttachFooter(args: {
  activePrompt: StructuredPromptItem | undefined
  promptUi: PromptUiState | null
  asyncQuestion: { itemId: string; text: string } | undefined
  statusLine: string
  composerText: string
  cols: number
}): string[] {
  const { activePrompt, promptUi, asyncQuestion, statusLine, composerText, cols } = args
  const footerLines: string[] = []
  if (activePrompt && promptUi) {
    appendLines(footerLines, formatPromptActionBarLines(activePrompt, promptUi, cols))
  } else if (asyncQuestion) {
    footerLines.push(
      `${ANSI.cyan}? ${sanitizeTerminalText(asyncQuestion.text, true).slice(0, Math.max(10, cols - 4))}${ANSI.reset}`,
      `${ANSI.dim}  Reply below or press Esc to skip${ANSI.reset}`
    )
  }
  footerLines.push(statusLine)
  if (!activePrompt) {
    footerLines.push(
      `${ANSI.bold}›${ANSI.reset} ${sanitizeTerminalText(composerText.replace(/\n/g, ' ↵ '), true)}█`
    )
  }
  return footerLines
}
