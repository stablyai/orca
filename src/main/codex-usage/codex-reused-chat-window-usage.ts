import { basename } from 'node:path'
import { resolveSessionFilePath } from '../native-chat/session-file-resolver'
import { visitJsonlLinesFromOffset } from '../usage/source-input/jsonl/jsonl-line-offsets'
import { parseCodexUsageRecord, type CodexUsageParseContext } from './codex-usage-record-parser'
import { attributeCodexUsageEvent } from './codex-usage-event-attribution'
import { codexUsageAggregation } from './codex-usage-aggregation'
import type { CodexUsageAttributedEvent, CodexUsageSession } from './types'

/**
 * Usage of only the token counts a reused chat's thread logged inside one run's window, so runs
 * that share the thread never count the same turn twice. Null when none can be dated into it.
 */
export async function readCodexReusedChatWindowUsage(
  threadId: string,
  window: { startedAt: number; completedAt: number }
): Promise<CodexUsageSession | null> {
  const rollout = await resolveSessionFilePath('codex', threadId, { hostOnly: true })
  if (!rollout) {
    return null
  }
  const context: CodexUsageParseContext = {
    sessionId: basename(rollout, '.jsonl'),
    rootSessionId: null,
    sessionCwd: null,
    currentCwd: null,
    currentModel: null,
    previousTotals: null
  }
  const events: CodexUsageAttributedEvent[] = []
  let undated = false
  // Reading from the start carries Codex's running total, so each event is its own delta.
  await visitJsonlLinesFromOffset(rollout, 0, (line) => {
    const event = parseCodexUsageRecord(line, context)
    if (!event) {
      return
    }
    const at = Date.parse(event.timestamp)
    if (!Number.isFinite(at)) {
      undated = true
    } else if (at >= window.startedAt && at <= window.completedAt) {
      const attributed = attributeCodexUsageEvent(event, () => null)
      if (attributed) {
        events.push(attributed)
      }
    }
  })
  if (undated) {
    return null
  }
  const { sessions } = codexUsageAggregation.aggregate(events)
  return sessions.find((session) => session.sessionId === threadId) ?? null
}
