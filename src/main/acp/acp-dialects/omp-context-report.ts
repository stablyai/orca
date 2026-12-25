import {
  MAX_CONTEXT_CATEGORIES,
  MAX_CONTEXT_CATEGORY_NAME_CHARS,
  type AgentSessionContextUsageCategory
} from '../../../shared/agent-session/conversation-context/agent-session-context-usage'
import { stripAnsiEscapeSequences } from '../../../shared/terminal/protocol/escape/ansi-escape-sequences'
import type { AcpContextReport } from './acp-context-report-dialect'

const HEADER = /^Context window: (\d+) tokens \((\d+)% used\)$/u
// The bar's filled and empty blocks, escaped: the server bundle is ASCII only.
const ROW = /^ {2}(\S.*?) +\[[\u2588\u2591]+\] +\d+% +(\d+) tokens$/u
// Savings estimates after the bars, not part of the window: `Snapcompact: …` or `Snapcompact (…):`.
const TRAILER = /^Snapcompact\b/u
const USED_IDS = new Map([
  ['System prompt', 'system_prompt'],
  ['System tools', 'system_tools'],
  ['Messages', 'messages']
])
// Rows for space not in use, under the names Claude's report gives them.
const UNUSED_ROWS = new Map([
  ['Auto-compact buf', { id: 'autocompact_buffer', name: 'Autocompact buffer' }],
  ['Free', { id: 'free_space', name: 'Free space' }]
])

/** Reads `/context` (context-report.ts): a header, then one bar per category. */
export function readOmpContextReport(text: string): AcpContextReport | null {
  // OMP 17 and 18 color the bars.
  const plain = stripAnsiEscapeSequences(text)
  // Asked of every streamed chunk outside the command's own request.
  if (!plain.includes('Context window: ')) {
    return null
  }
  const [first = '', ...lines] = plain.trim().split(/\r?\n/u)
  const header = HEADER.exec(first)
  const windowTokens = Number(header?.[1])
  if (!header || !(windowTokens > 0)) {
    return null
  }
  const categories: AgentSessionContextUsageCategory[] = []
  let usedTokens = 0
  for (const line of lines) {
    if (TRAILER.test(line)) {
      break
    }
    const row = ROW.exec(line)
    if (!row) {
      // Without this row the total would be too low.
      return null
    }
    const label = row[1]!
    const tokens = Number(row[2])
    const unused = UNUSED_ROWS.get(label)
    if (unused === undefined) {
      usedTokens += tokens
    }
    if (
      categories.length < MAX_CONTEXT_CATEGORIES &&
      label.length <= MAX_CONTEXT_CATEGORY_NAME_CHARS
    ) {
      const id = USED_IDS.get(label)
      const category = unused ?? { ...(id ? { id } : {}), name: label }
      categories.push({ ...category, tokens })
    }
  }
  return usedTokens > 0
    ? { usedTokens, windowTokens, percentage: Number(header[2]), categories }
    : null
}
