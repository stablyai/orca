import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import { usageLimitResetsAt } from '#shared/agent-session/failures/agent-session-usage-limit'
import type { RuntimeTerminalRowMetadata } from '#shared/terminal/runtime/runtime-terminal-contracts'
import { providerResetWaitMs } from '../../../acp/acp-dialects/provider-reset-wait'
import type { AutomaticSwitchTerminalLimit } from '../../../providers/accounts/automatic-switch-adapter'

// Cursor's quota notice: "Weekly usage limit reached. It resets in 1 day." (sometimes prefixed by "Error:").
const CURSOR_USAGE_LIMIT_NOTICE =
  /(?:^|\r?\n)[ \t]*(?:Error:\s*)?(?:(?:Weekly|Daily|Monthly)\s+usage\s+limit\s+reached\b|usage\s+limit\s+reached\.?\s+It\s+resets\s+in\b)/i

// Projection drops blank rows, so the notice is bounded to the bottom lines around the composer/footer.
const CURSOR_SCREEN_NOTICE_LINES = 6

export type CursorTerminalScreen = {
  lines: readonly string[]
  tailRows?: readonly RuntimeTerminalRowMetadata[]
}

export type CursorTerminalUsageLimitMatch = {
  limit: AutomaticSwitchTerminalLimit
  detail: string
}

function unwrapScreenLines(
  lines: readonly string[],
  rows: readonly RuntimeTerminalRowMetadata[] | undefined
): string[] {
  if (
    !rows ||
    rows.length !== lines.length ||
    !rows.every((row) => typeof row?.wrapped === 'boolean')
  ) {
    return [...lines]
  }
  const logical: string[] = []
  let trailingSpace = false
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    if (logical.length > 0 && rows[i].wrapped) {
      logical[logical.length - 1] += `${trailingSpace ? ' ' : ''}${line}`
    } else {
      logical.push(line)
    }
    trailingSpace = rows[i].trailingSpaces > 0
  }
  return logical
}

function recentScreenText(screen: CursorTerminalScreen, toolOutput?: string): string | undefined {
  const logical = unwrapScreenLines(screen.lines, screen.tailRows)
  if (logical.length === 0) {
    return undefined
  }
  const recent = logical.slice(-CURSOR_SCREEN_NOTICE_LINES)
  // Only the final Cursor error region is a stop notice; earlier lines may be tool output.
  const lastError = recent.findLastIndex((line) => /^\s*Error:/i.test(line))
  if (lastError === -1) {
    // A bare notice in a tool-output tail has no Cursor error provenance.
    return toolOutput === undefined ? recent.join('\n') : undefined
  }
  const error = recent[lastError]
  const region = /^\s*Error:\s*$/i.test(error)
    ? recent.slice(lastError, lastError + 2).join('\n')
    : error
  if (toolOutput !== undefined) {
    const screenNotice = lastNoticeMatch(region)
    if (screenNotice) {
      const detail = noticeLineDetail(region, screenNotice)
        .replace(/^Error:\s*/i, '')
        .toLowerCase()
      const quoted = toolOutput.replace(/\s+/g, ' ').toLowerCase()
      if (quoted.includes(detail)) {
        return undefined
      }
    }
  }
  return region
}

function lastNoticeMatch(text: string): RegExpExecArray | null {
  const pattern = new RegExp(CURSOR_USAGE_LIMIT_NOTICE.source, 'gi')
  let match: RegExpExecArray | null = null
  for (const candidate of text.matchAll(pattern)) {
    match = candidate
  }
  return match
}

/** The matched notice's own logical line, so a reset phrase on a later line cannot attach to it. */
function noticeLineDetail(text: string, match: RegExpExecArray): string {
  const leadingBreak = match[0].startsWith('\r\n') ? 2 : match[0].startsWith('\n') ? 1 : 0
  const lineStart = match.index + leadingBreak
  const lineEnd = text.indexOf('\n', match.index + match[0].length)
  return text
    .slice(lineStart, lineEnd === -1 ? text.length : lineEnd)
    .slice(0, 160)
    .replace(/\s+/g, ' ')
    .trim()
}

export function detectCursorTerminalUsageLimit(
  row: AgentStatusIpcPayload,
  now: number,
  screen?: CursorTerminalScreen
): CursorTerminalUsageLimitMatch | null {
  if (row.agentType !== 'cursor') {
    return null
  }
  if (!screen && row.mainAgent?.outcome !== 'failure' && !row.mainAgent?.failure) {
    return null
  }
  const texts = [
    row.mainAgent?.failure?.message,
    row.lastAssistantMessageIsToolOutput ? undefined : row.lastAssistantMessage,
    screen
      ? recentScreenText(
          screen,
          row.lastAssistantMessageIsToolOutput ? (row.lastAssistantMessage ?? '') : undefined
        )
      : undefined
  ]
  let fallback: CursorTerminalUsageLimitMatch | null = null
  for (const text of texts) {
    if (!text) {
      continue
    }
    const match = lastNoticeMatch(text)
    if (!match) {
      continue
    }
    const detail = noticeLineDetail(text, match)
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
