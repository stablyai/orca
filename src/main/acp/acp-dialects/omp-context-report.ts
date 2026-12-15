import {
  MAX_CONTEXT_CATEGORIES,
  MAX_CONTEXT_CATEGORY_NAME_CHARS,
  type AgentSessionContextUsageCategory
} from '../../../shared/agent-session/conversation-context/agent-session-context-usage'
import type { AcpContextReport } from './acp-context-report-dialect'

const HEADER = /^Context window: (\d+) tokens \((\d+)% used\)$/u
const ROW = /^ {2}(\S.*?) +\[[█░]+\] +\d+% +(\d+) tokens$/u
// Rows for space not in use, under the names Claude's report gives them.
const UNUSED_ROWS: Readonly<Record<string, string>> = {
  'Auto-compact buf': 'Autocompact buffer',
  Free: 'Free space'
}

/** Reads `/context` (context-report.ts): a header, then one bar per category. */
export function readOmpContextReport(text: string): AcpContextReport | null {
  const [first = '', ...lines] = text.trim().split(/\r?\n/u)
  const header = HEADER.exec(first)
  const windowTokens = Number(header?.[1])
  if (!header || !(windowTokens > 0)) {
    return null
  }
  const categories: AgentSessionContextUsageCategory[] = []
  let usedTokens = 0
  for (const line of lines) {
    const row = ROW.exec(line)
    if (!row) {
      // Snapcompact estimates follow the bars; they are not part of the window.
      break
    }
    const label = row[1]!
    const tokens = Number(row[2])
    const unused = UNUSED_ROWS[label]
    if (unused === undefined) {
      usedTokens += tokens
    }
    if (
      categories.length < MAX_CONTEXT_CATEGORIES &&
      label.length <= MAX_CONTEXT_CATEGORY_NAME_CHARS
    ) {
      categories.push({ name: unused ?? label, tokens })
    }
  }
  return usedTokens > 0
    ? { usedTokens, windowTokens, percentage: Number(header[2]), categories }
    : null
}
