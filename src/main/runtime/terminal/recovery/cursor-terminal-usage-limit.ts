import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { usageLimitResetsAt } from '../../../../shared/agent-session/failures/agent-session-usage-limit'
import { providerResetWaitMs } from '../../../acp/acp-dialects/provider-reset-wait'
import type { AutomaticSwitchTerminalLimit } from '../../../providers/accounts/automatic-switch-adapter'

// Cursor's quota notice: "Weekly usage limit reached. It resets in 1 day." (sometimes prefixed by "Error:").
const CURSOR_USAGE_LIMIT_NOTICE =
  /(?:^|\r?\n)[ \t]*(?:Error:\s*)?(?:(?:Weekly|Daily|Monthly)\s+usage\s+limit\s+reached\b|usage\s+limit\s+reached\.?\s+It\s+resets\s+in\b)/i

export type CursorTerminalUsageLimitMatch = {
  limit: AutomaticSwitchTerminalLimit
  detail: string
}

export function detectCursorTerminalUsageLimit(
  row: AgentStatusIpcPayload,
  now: number,
  screenText?: string
): CursorTerminalUsageLimitMatch | null {
  if (row.agentType !== 'cursor') {
    return null
  }
  if (screenText === undefined && row.mainAgent?.outcome !== 'failure' && !row.mainAgent?.failure) {
    return null
  }
  const texts = [
    row.mainAgent?.failure?.message,
    row.lastAssistantMessageIsToolOutput ? undefined : row.lastAssistantMessage,
    row.lastAssistantMessageIsToolOutput ? undefined : screenText
  ]
  let fallback: CursorTerminalUsageLimitMatch | null = null
  for (const text of texts) {
    if (!text) {
      continue
    }
    const match = CURSOR_USAGE_LIMIT_NOTICE.exec(text)
    if (!match) {
      continue
    }
    const detail = text
      .slice(match.index, match.index + 160)
      .replace(/\s+/g, ' ')
      .trim()
    const matchedWindow = /weekly\s+usage\s+limit\s+reached/i.test(detail)
      ? ('weekly' as const)
      : undefined
    const wait = providerResetWaitMs(detail)
    if (wait === undefined) {
      fallback ??= {
        limit: { ...(matchedWindow && { window: matchedWindow }) },
        detail
      }
      continue
    }
    const at = row.mainAgent?.stateStartedAt ?? now
    const resetsAt = usageLimitResetsAt(Math.round(at + wait), at)
    const window = matchedWindow ?? fallback?.limit.window
    return {
      limit: {
        ...(window && { window }),
        ...(resetsAt !== undefined && { resetsAt })
      },
      detail
    }
  }
  return fallback
}

export function detectCursorTerminalLimit(
  row: AgentStatusIpcPayload,
  now: number
): { provider: 'cursor'; limit: AutomaticSwitchTerminalLimit } | null {
  const match = detectCursorTerminalUsageLimit(row, now)
  return match ? { provider: 'cursor', limit: match.limit } : null
}
